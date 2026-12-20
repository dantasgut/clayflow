import { describe, expect, it } from 'vitest';
import type {
    EngineCore,
    IndirectBufferSpec,
    StorageBufferSpec,
} from '../../../scene/contracts/gpu';
import { AttributeLayout, type AttributeDomain } from '../../../scene/graph/AttributeLayout';
import { compileSetGraph } from '../../../scene/graph/compileSetGraph';
import { NodeGraph, graphArgument } from '../../../scene/graph/NodeGraph';
import { Subgraph } from '../../../scene/graph/Subgraph';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import type { SetNodeContext, SetNodeDefinition } from '../../../scene/graph/SetNode';
import { specName, workHarness } from '../../gpu/__tests__/helpers/workHarness';
import { recordingFrame } from '../../physics/__tests__/helpers/recordingFrame';
import { fromJSON, toJSON } from '../../../scene/graph/serialize';
import { defaultNodeRegistry, nodes } from '../index';
import {
    box,
    deleteGeometry as referenceDelete,
    grid,
    joinGeometry as referenceJoin,
    meshToPoints as referenceToPoints,
    spacePoints,
    storeAttribute as referenceStore,
    subdivide as referenceSubdivide,
    transferAttribute,
    type ReferenceMesh,
} from '../reference/set';
import { attribute, convertDomain, storeAttribute } from '../set/attributes';
import { attributesMixer } from '../set/attributeShaders';
import { deleteGeometry, meshToPoints, subdivideTableSize } from '../set/meshOps';
import { spacedValues } from '../set/points';
import { transferKernel } from '../set/originTransfer';

// As operações de malha que mudam a quantidade de elementos (spec 049, US4): a referência na CPU (o que cada uma tem
// de dar), a montagem dos programas, os passes e o plano dos atributos.

describe('referência das operações de malha (spec 049, T025)', () => {
    const quad: ReferenceMesh = grid(2, 2, 2, 2);

    it('juntar: os elementos de a, depois os de b com os índices deslocados; a origem diz a entrada', () => {
        const j = referenceJoin(quad, box([1, 1, 1]));
        expect(j.vertices.length / 8).toBe(4 + 24);
        expect(j.triangles.length / 3).toBe(2 + 12);
        expect([...j.triangles.slice(0, 6)]).toEqual([...quad.triangles]);
        expect([...j.triangles.slice(6, 9)]).toEqual([4, 5, 6]);
        expect(j.pointOrigins[3]).toEqual({ indices: [3], weights: [1], source: 0 });
        expect(j.pointOrigins[4]).toEqual({ indices: [0], weights: [1], source: 1 });
        // O atributo de cada entrada segue com os elementos dela.
        expect(
            [...transferAttribute(j.pointOrigins, [1, 2, 3, 4], new Array(24).fill(9))].slice(2, 6),
        ).toEqual([3, 4, 9, 9]);
    });

    it('apagar por ponto: saem os vértices selecionados e as faces que os usavam; os índices são refeitos', () => {
        const mesh = grid(3, 3, 2, 2);
        // Apaga o vértice do canto (índice 0): sai o único triângulo que o usa... e o outro da célula fica.
        const d = referenceDelete(mesh, 'point', (e) => (e.index === 0 ? 1 : 0));
        expect(d.vertices.length / 8).toBe(8);
        expect(d.triangles.length / 3).toBe(7);
        expect(d.pointOrigins.map((o) => o.indices[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        // O primeiro triângulo que fica era (1, 4, 3) e vira (0, 3, 2).
        expect([...d.triangles.slice(0, 3)]).toEqual([0, 3, 2]);
        expect(d.faceOrigins[0]!.indices).toEqual([1]);
        // Nada selecionado: tudo fica; tudo selecionado: nada fica.
        expect(referenceDelete(mesh, 'point', () => 0).triangles.length).toBe(
            mesh.triangles.length,
        );
        expect(referenceDelete(mesh, 'point', () => 1).vertices.length).toBe(0);
    });

    it('apagar por face: saem as faces selecionadas; os vértices ficam todos', () => {
        const mesh = grid(3, 3, 2, 2);
        const d = referenceDelete(mesh, 'face', (e) => (e.index % 2 === 0 ? 1 : 0));
        expect(d.vertices.length).toBe(mesh.vertices.length);
        expect(d.faceOrigins.map((o) => o.indices[0])).toEqual([1, 3, 5, 7]);
        expect([...d.triangles.slice(0, 3)]).toEqual([...mesh.triangles.slice(3, 6)]);
    });

    it('subdividir: um vértice por aresta (a partilhada, um só), quatro triângulos por triângulo, o mesmo sentido', () => {
        const s = referenceSubdivide(quad);
        // 4 vértices + 5 arestas (a diagonal é partilhada); 2 → 8 triângulos.
        expect(s.vertices.length / 8).toBe(9);
        expect(s.triangles.length / 3).toBe(8);
        // A área total não muda, e todas as faces seguem viradas para +y.
        const area = (m: ReferenceMesh): number => {
            let sum = 0;
            for (let t = 0; t < m.triangles.length / 3; t++) {
                const [a, b, c] = [0, 1, 2].map((k) => m.triangles[t * 3 + k]!) as [
                    number,
                    number,
                    number,
                ];
                const p = (v: number) => [m.vertices[v * 8]!, m.vertices[v * 8 + 2]!];
                const [pa, pb, pc] = [p(a), p(b), p(c)];
                // (b − a) × (c − a) em y, com x e z do plano.
                const y =
                    (pb[1]! - pa[1]!) * (pc[0]! - pa[0]!) - (pb[0]! - pa[0]!) * (pc[1]! - pa[1]!);
                expect(y).toBeGreaterThan(0);
                sum += y / 2;
            }
            return sum;
        };
        expect(area(s)).toBeCloseTo(area(quad), 12);
        // O vértice novo fica no meio, e a origem são os dois da aresta, com metade cada.
        expect(s.pointOrigins[4]).toEqual({ indices: [0, 1], weights: [0.5, 0.5], source: 0 });
        expect([...transferAttribute(s.pointOrigins, [0, 2, 4, 6])].slice(4, 6)).toEqual([1, 3]);
        expect(s.faceOrigins.map((o) => o.indices[0])).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
        // Caixa fechada: 24 vértices (os cantos não são partilhados entre as faces) + 5 arestas por face.
        expect(referenceSubdivide(box([1, 1, 1])).vertices.length / 8).toBe(24 + 30);
    });

    it('malha em pontos: por vértice, o vértice; por face, o centro, a normal da face e a média dos três', () => {
        const byVertex = referenceToPoints(quad, 'vertices');
        expect([...byVertex.points.slice(0, 6)]).toEqual([...quad.vertices.slice(0, 6)]);
        const byFace = referenceToPoints(quad, 'faces');
        expect(byFace.points.length / 6).toBe(2);
        expect([...byFace.points.slice(3, 6)]).toEqual([0, 1, 0]);
        const height = referenceStore(quad, 'point', (e) => e.index * 3);
        expect(transferAttribute(byFace.origins, height)[0]).toBeCloseTo((0 + 3 + 6) / 3, 12);
    });
});

const counts: IndirectBufferSpec = {
    kind: 'buffer',
    subkind: 'indirect',
    discriminator: 'counts',
    byteSize: 16 * SetCountSchema.stride,
};

const storage = (discriminator: string): StorageBufferSpec => ({
    kind: 'buffer',
    subkind: 'storage',
    discriminator,
    byteSize: 1024,
});

const SLOTS: Record<string, number> = {
    'in:mesh.vertices': 1,
    'in:mesh.triangles': 2,
    'in:a.vertices': 1,
    'in:a.triangles': 2,
    'in:b.vertices': 3,
    'in:b.triangles': 4,
    'out:mesh.vertices': 5,
    'out:mesh.triangles': 6,
    'out:points.points': 7,
};

function context(h: ReturnType<typeof workHarness>, layout: AttributeLayout): SetNodeContext {
    const set = (side: string, port: string, name: string) => ({
        buffer: storage(`${side}:${port}.${name}`),
        capacity: 64,
        slot: SLOTS[`${side}:${port}.${name}`] ?? 0,
    });
    return {
        core: h.core,
        work: h.ctx,
        id: 'n',
        counts,
        input: (port, name) => set('in', port, name),
        output: (port, name) => set('out', port, name),
        point: () => undefined,
        layout,
        attributes: (side, port, domain: AttributeDomain) =>
            layout.schema(domain) === undefined
                ? undefined
                : { buffer: storage(`${side}:${port}.@${domain}`), capacity: 64, slot: 0 },
        values: () => ({}),
        target: () => undefined,
        targetSource: () => undefined,
        targetPool: () => undefined,
        resources: [],
        poolRange: () => undefined,
        track: () => undefined,
    };
}

const sourceOf = (core: EngineCore, discriminator: string): string => {
    const calls = (core.create as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const p = calls
        .map((c) => c[0] as { kind: string; shader?: { source: string } })
        .find((s) => s.kind === 'pipeline' && specName(s) === discriminator);
    if (p === undefined) throw new Error(`sem pipeline ${discriminator}`);
    return p.shader!.source;
};

function labels(def: SetNodeDefinition, ctx: SetNodeContext): string[] {
    const instance = def.create(ctx);
    instance.update();
    const rec = recordingFrame();
    instance.record(rec.frame);
    instance.dispose();
    return rec.passes.map((p) => p.label);
}

const layout = AttributeLayout.of([
    { name: 'slope', type: 'f32', domain: 'point' },
    { name: 'kind', type: 'i32', domain: 'point' },
    { name: 'tint', type: 'color', domain: 'face' },
]);

describe('o transporte dos atributos pelo mapa de origem (spec 049, T018)', () => {
    it('o programa gerado soma os números e os vetores com os pesos, e leva os inteiros do primeiro', () => {
        const kernel = transferKernel(layout, 'point', 1)!;
        expect(kernel.shader.source).toContain(
            'r.slope = x.slope * o.wa + y.slope * o.wb + z.slope * o.wc;',
        );
        expect(kernel.shader.source).toContain('r.kind = x.kind;');
        expect(kernel.shader.source).not.toContain('transfer_in_1');
        const two = transferKernel(layout, 'face', 2)!;
        expect(two.shader.source).toContain('if (o.source == 0u) {');
        expect(two.shader.source).toContain('let x = transfer_in_1[o.a];');
        expect(two.sources).toHaveLength(2);
        expect(transferKernel(AttributeLayout.empty, 'point', 1)).toBeUndefined();
    });
});

describe('nós de malha que mudam a quantidade de elementos (spec 049, T020–T024)', () => {
    it('juntar: as contagens, os dois conjuntos e, com atributos, o transporte dos dois domínios', () => {
        const h = workHarness();
        expect(
            labels(nodes.set.joinGeometry, context(h, layout)).filter((l) => l.startsWith('set.')),
        ).toEqual([
            'set.joinGeometry.count',
            'set.joinGeometry.vertices',
            'set.joinGeometry.triangles',
            'set.joinGeometry.transfer.point',
            'set.joinGeometry.transfer.face',
        ]);
        const source = sourceOf(h.core, 'n:vertices_pipeline');
        expect(source).toContain(
            'fn set_write_point_origin(i: u32, o: SetOrigin) { point_origin_out[i] = o; }',
        );
        expect(source).toContain(
            'mesh_triangles_out[i] = MeshTriangle(t.a + shift, t.b + shift, t.c + shift);',
        );
        // Sem atributos no grafo: nada de transporte, e o escritor da origem não escreve.
        const bare = workHarness();
        expect(
            labels(nodes.set.joinGeometry, context(bare, AttributeLayout.empty)).filter((l) =>
                l.includes('transfer'),
            ),
        ).toEqual([]);
        expect(sourceOf(bare.core, 'n:vertices_pipeline')).toContain(
            'fn set_write_point_origin(i: u32, o: SetOrigin) {}',
        );
        expect(
            nodes.set.joinGeometry.capacity({
                values: {},
                input: (port) => (port === 'a' ? 10 : 5),
            }),
        ).toEqual({ 'mesh.vertices': 15, 'mesh.triangles': 15 });
    });

    it('apagar por ponto: compacta os vértices, refaz os índices e compacta os triângulos', () => {
        const h = workHarness();
        const passes = labels(deleteGeometry('point'), context(h, layout));
        const own = passes.filter((l) => l.startsWith('set.deleteGeometry'));
        expect(own).toEqual([
            'set.deleteGeometry.vertices.accepted',
            'set.deleteGeometry.vertices',
            'set.deleteGeometry.triangles.accepted',
            'set.deleteGeometry.triangles',
            'set.deleteGeometry.transfer.point',
            'set.deleteGeometry.transfer.face',
        ]);
        expect(sourceOf(h.core, 'n:triangles_pipeline')).toContain('delete_remap[t.a] - 1u');
        expect(deleteGeometry('point')).toBe(deleteGeometry());
    });

    it('apagar por face: só os triângulos; os vértices são os da entrada', () => {
        const h = workHarness();
        const node = deleteGeometry('face');
        expect(node.shares).toEqual({ 'mesh.vertices': 'mesh.vertices' });
        const own = labels(node, context(h, layout)).filter((l) =>
            l.startsWith('set.deleteGeometry'),
        );
        expect(own).toEqual([
            'set.deleteGeometry.triangles.accepted',
            'set.deleteGeometry.triangles',
            'set.deleteGeometry.transfer.face',
        ]);
    });

    it('subdividir: a tabela das arestas, as donas, a compactação e os dois conjuntos', () => {
        const h = workHarness();
        const own = labels(nodes.set.subdivide, context(h, layout)).filter((l) =>
            l.startsWith('set.subdivide'),
        );
        expect(own).toEqual([
            'set.subdivide.edgesCount',
            'set.subdivide.insert',
            'set.subdivide.owner',
            'set.subdivide.verticesCount',
            'set.subdivide.vertices',
            'set.subdivide.triangles',
            'set.subdivide.transfer.point',
            'set.subdivide.transfer.face',
        ]);
        expect(nodes.set.subdivide.capacity({ values: {}, input: () => 10 })).toEqual({
            'mesh.vertices': 40,
            'mesh.triangles': 40,
        });
        // A tabela tem pelo menos o dobro das arestas, em potência de dois.
        expect(subdivideTableSize(1)).toBe(16);
        expect(subdivideTableSize(100)).toBe(1024);
        expect(subdivideTableSize(1000)).toBe(8192);
    });

    it('malha em pontos: por vértice, um programa; por face, o programa e o transporte', () => {
        const h = workHarness();
        expect(labels(meshToPoints('vertices'), context(h, layout))).toEqual(['set.meshToPoints']);
        expect(labels(meshToPoints('faces'), context(workHarness(), layout))).toEqual([
            'set.meshToPoints',
            'set.meshToPoints.transfer.point',
        ]);
    });
});

describe('o plano dos atributos nas operações de malha (spec 049, T018)', () => {
    const plan = (middle: Record<string, SetNodeDefinition>, links: [string, string][]) =>
        compileSetGraph(
            new NodeGraph({
                nodes: {
                    src: nodes.set.grid,
                    keep: storeAttribute('slope', 'f32'),
                    ...middle,
                },
                links: [['src.mesh', 'keep.mesh'], ...links],
            }),
            () => ({}),
        );

    it('quem muda a quantidade de elementos tem buffer de atributos próprio na saída', () => {
        const p = plan({ cut: deleteGeometry('point'), out: nodes.set.meshOutput }, [
            ['keep.mesh', 'cut.mesh'],
            ['cut.mesh', 'out.mesh'],
        ]);
        const cut = p.nodes.find((n) => n.id === 'cut')!;
        expect(cut.attributeOutputs.get('mesh.point')!.key).toBe('cut.mesh.@point');
        expect(cut.attributeInputs.get('mesh.point')!.key).toBe('keep.mesh.@point');
    });

    it('apagar por face partilha os vértices: os atributos por ponto são os da entrada', () => {
        const p = plan({ cut: deleteGeometry('face'), out: nodes.set.meshOutput }, [
            ['keep.mesh', 'cut.mesh'],
            ['cut.mesh', 'out.mesh'],
        ]);
        const cut = p.nodes.find((n) => n.id === 'cut')!;
        expect(cut.attributeOutputs.get('mesh.point')!.key).toBe('keep.mesh.@point');
    });

    it('pontos dos vértices herdam o buffer da malha; pontos das faces têm o seu', () => {
        const byVertex = plan({ pts: meshToPoints('vertices'), out: nodes.set.pointsOutput }, [
            ['keep.mesh', 'pts.mesh'],
            ['pts.points', 'out.points'],
        ]);
        expect(
            byVertex.nodes.find((n) => n.id === 'pts')!.attributeOutputs.get('points.point')!.key,
        ).toBe('keep.mesh.@point');
        const byFace = plan({ pts: meshToPoints('faces'), out: nodes.set.pointsOutput }, [
            ['keep.mesh', 'pts.mesh'],
            ['pts.points', 'out.points'],
        ]);
        expect(
            byFace.nodes.find((n) => n.id === 'pts')!.attributeOutputs.get('points.point')!.key,
        ).toBe('pts.points.@point');
    });
});

describe('distribuição de pontos com atributos e com distância mínima (spec 049, T024)', () => {
    it('referência da distância mínima: ninguém fica a menos da distância, e quem saiu tem um vizinho que ficou', () => {
        // 200 pontos num quadrado de lado 1, por um gerador fixo.
        let seed = 12345;
        const next = (): number => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 2 ** 32;
        };
        const positions = Float64Array.from({ length: 600 }, (_, k) => (k % 3 === 1 ? 0 : next()));
        const ids = Array.from({ length: 200 }, (_, i) => i);
        const distance = 0.1;
        const kept = spacePoints(positions, ids, distance, 7, 16);
        const apart = (i: number, j: number): number =>
            Math.hypot(
                positions[i * 3]! - positions[j * 3]!,
                positions[i * 3 + 2]! - positions[j * 3 + 2]!,
            );
        for (const i of kept)
            for (const j of kept) if (i < j) expect(apart(i, j)).toBeGreaterThanOrEqual(distance);
        const set = new Set(kept);
        for (let i = 0; i < 200; i++)
            if (!set.has(i)) expect(kept.some((j) => apart(i, j) < distance)).toBe(true);
        expect(kept.length).toBeGreaterThan(30);
        expect(kept.length).toBeLessThan(200);
        // Outra semente: outra escolha; a mesma semente: a mesma.
        expect(spacePoints(positions, ids, distance, 7, 16)).toEqual(kept);
        expect(spacePoints(positions, ids, distance, 8, 16)).not.toEqual(kept);
        // Distância zero: todos ficam.
        expect(spacePoints(positions, ids, 0, 7, 2)).toHaveLength(200);
    });

    it('as rodadas são pares e a distância não é negativa', () => {
        expect(spacedValues({})).toEqual({ distance: 0.1, rounds: 16 });
        expect(spacedValues({ distance: -1, rounds: 5 })).toEqual({ distance: 0, rounds: 6 });
        expect(spacedValues({ rounds: 0 })).toEqual({ distance: 0.1, rounds: 2 });
    });

    it('o carregador interpolado soma os números com os pesos e leva os inteiros do primeiro vértice', () => {
        const mixer = attributesMixer(layout)!;
        expect(mixer.module.source).toContain(
            'attr_point_slope = x.slope * weights.x + y.slope * weights.y + z.slope * weights.z;',
        );
        expect(mixer.module.source).toContain('attr_point_kind = x.kind;');
        expect(attributesMixer(AttributeLayout.empty)).toBeUndefined();
    });

    it('distribuir: os pontos levam os atributos; a regra da densidade os lê interpolados', () => {
        const h = workHarness();
        const own = labels(nodes.set.distributeOnMesh, context(h, layout)).filter((l) =>
            l.startsWith('set.distributeOnMesh'),
        );
        expect(own).toEqual([
            'set.distributeOnMesh.candidates',
            'set.distributeOnMesh.accepted',
            'set.distributeOnMesh.points',
            'set.distributeOnMesh.transfer.point',
        ]);
        expect(sourceOf(h.core, 'n:points_pipeline')).toContain(
            'SetOrigin(s.corners.x, s.corners.y, s.corners.z, 0u, s.weights.x, s.weights.y, s.weights.z, 0.0)',
        );
    });

    it('com distância mínima: os itens, a grade, as rodadas aos pares e a compactação dos que ficam', () => {
        const h = workHarness();
        const ctx = {
            ...context(h, AttributeLayout.empty),
            values: () => ({ rounds: 4, distance: 0.2 }),
        };
        const own = labels(nodes.set.distributeSpaced, ctx).filter((l) =>
            l.startsWith('set.distributeSpaced'),
        );
        expect(own.filter((l) => l === 'set.distributeSpaced.round')).toHaveLength(4);
        expect(
            own.filter((l) => !l.includes('.grid.') && l !== 'set.distributeSpaced.round'),
        ).toEqual([
            'set.distributeSpaced.candidates',
            'set.distributeSpaced.accepted',
            'set.distributeSpaced.items',
            'set.distributeSpaced.kept',
            'set.distributeSpaced.points',
        ]);
        expect(own.some((l) => l.startsWith('set.distributeSpaced.grid.'))).toBe(true);
        expect(Object.keys(nodes.set.distributeSpaced.params)).toEqual([
            'per_triangle',
            'seed',
            'distance',
            'rounds',
        ]);
    });
});

describe('a serialização dos nós de geometria (spec 049, T057)', () => {
    it('os nós criados por função voltam pelo nome: os mesmos objetos', () => {
        const r = defaultNodeRegistry;
        expect(r.get('set.storeAttribute.mesh.point.slope.f32')).toBe(
            storeAttribute('slope', 'f32'),
        );
        expect(r.get('set.storeAttribute.points.point.age.i32')).toBe(
            storeAttribute('age', 'i32', 'point', 'points'),
        );
        expect(r.get('input.attribute.face.tint.color')).toBe(attribute('tint', 'color', 'face'));
        expect(r.get('set.convertDomain.face.top.f32')).toBe(convertDomain('top', 'f32', 'face'));
        expect(r.get('set.deleteGeometry.face')).toBe(deleteGeometry('face'));
        expect(r.get('set.meshToPoints.faces')).toBe(meshToPoints('faces'));
        // Nomes que não são da família.
        expect(r.get('set.storeAttribute.mesh.point.slope.f64')).toBeUndefined();
        expect(r.get('set.storeAttribute.points.face.slope.f32')).toBeUndefined();
        expect(r.get('input.attribute.point.slope')).toBeUndefined();
        expect(r.get('set.convertDomain.point.kind.i32')).toBeUndefined();
    });

    it('um grafo de geometria com atributos, operações e regras vai a texto e volta com a mesma forma e o mesmo plano', () => {
        const graph = new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [5, 5] }),
                h: storeAttribute('h', 'f32'),
                rd: attribute('h', 'f32').with({}),
                cut: deleteGeometry('point'),
                s: nodes.set.subdivide,
                b: nodes.set.sphere.with({ radius: 0.5 }),
                j: nodes.set.joinGeometry,
                pts: nodes.set.distributeSpaced.with({ distance: 0.2 }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['g.mesh', 'h.mesh'],
                ['h.mesh', 'cut.mesh'],
                ['rd.value', 'cut.selection'],
                ['cut.mesh', 's.mesh'],
                ['s.mesh', 'j.a'],
                ['b.mesh', 'j.b'],
                ['j.mesh', 'pts.mesh'],
                ['j.mesh', 'out.mesh'],
            ],
        });
        const json = toJSON(graph, defaultNodeRegistry);
        const back = fromJSON(JSON.parse(JSON.stringify(json)) as typeof json, defaultNodeRegistry);
        expect(toJSON(back, defaultNodeRegistry)).toEqual(json);
        const shape = (g: NodeGraph) => {
            const p = compileSetGraph(g, (n) => g.node(n).values);
            return {
                sets: p.sets.map((x) => [x.key, x.capacity, x.slot, x.count]),
                layout: p.attributes.all().map((a) => `${a.domain}.${a.name}:${a.type}`),
            };
        };
        expect(shape(back)).toEqual(shape(graph));
    });
});

describe('sub-grafos de conjunto com atributos e regras (spec 049, T056)', () => {
    // Um sub-grafo que guarda a altura como atributo e apaga o que fica abaixo do limite exposto.
    const trim = Subgraph.set(
        new NodeGraph({
            nodes: {
                p: graphArgument('position'),
                xyz: nodes.math.split3,
                keep: storeAttribute('height', 'f32'),
                rd: attribute('height', 'f32').with({}),
                limit: nodes.math.value.with({ value: 0.5 }),
                below: nodes.condition.compare,
                cut: deleteGeometry('point'),
            },
            links: [
                ['p.value', 'xyz.v'],
                ['xyz.y', 'keep.value'],
                ['keep.mesh', 'cut.mesh'],
                ['rd.value', 'below.a'],
                ['limit.value', 'below.b'],
                ['below.value', 'cut.selection'],
            ],
            open: ['keep.mesh'],
        }),
        { name: 'sub.trim', inputs: { mesh: 'keep.mesh' }, outputs: { mesh: 'cut.mesh' } },
    );
    const outer = (): NodeGraph =>
        new NodeGraph({
            nodes: {
                g: nodes.set.sphere,
                a: trim,
                // Fora do sub-grafo, o atributo guardado dentro dele segue na geometria.
                rd: attribute('height', 'f32').with({}),
                up: nodes.set.displace,
                out: nodes.set.meshOutput,
            },
            links: [
                ['g.mesh', 'a.mesh'],
                ['a.mesh', 'up.mesh'],
                ['rd.value', 'up.height'],
                ['up.mesh', 'out.mesh'],
            ],
        });

    it('o atributo guardado dentro do sub-grafo é lido dentro e fora dele; as regras ficam fundidas nos nós de dentro', () => {
        const g = outer();
        const p = compileSetGraph(g, (n) => g.node(n).values);
        expect(p.attributes.all().map((a) => `${a.domain}.${a.name}`)).toEqual(['point.height']);
        expect(g.setOrder()).toEqual(['g', 'a_keep', 'a_cut', 'up', 'out']);
        const cut = p.nodes.find((n) => n.id === 'a_cut')!;
        expect([...cut.points.keys()]).toEqual(['selection']);
        // Depois de apagar, o atributo segue num buffer próprio do nó, e é esse que o deslocar lê.
        expect(p.nodes.find((n) => n.id === 'up')!.attributeInputs.get('mesh.point')!.key).toBe(
            'a_cut.mesh.@point',
        );
    });

    it('vai a texto e volta com o mesmo plano', () => {
        const g = outer();
        const json = toJSON(g, defaultNodeRegistry);
        const back = fromJSON(JSON.parse(JSON.stringify(json)) as typeof json, defaultNodeRegistry);
        const keys = (x: NodeGraph) =>
            compileSetGraph(x, (n) => x.node(n).values).sets.map((s) => [
                s.key,
                s.capacity,
                s.slot,
            ]);
        expect(keys(back)).toEqual(keys(g));
        expect(toJSON(back, defaultNodeRegistry)).toEqual(json);
    });
});
