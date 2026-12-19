import { describe, expect, it } from 'vitest';
import { AttributeLayout } from '../../../scene/graph/AttributeLayout';
import { compileSetGraph } from '../../../scene/graph/compileSetGraph';
import { NodeGraph } from '../../../scene/graph/NodeGraph';
import { NodeGraphError } from '../../../scene/graph/NodeGraphError';
import { defaultNodeRegistry, nodes } from '../index';
import { alignQuaternion, eulerQuaternion, instanceOnPoints as reference } from '../reference/set';
import { attribute, storeAttribute } from '../set/attributes';
import { instanceOnPoints } from '../set/instances';
import { meshToPoints } from '../set/meshOps';
import { INSTANCES } from '../set/schemas';

// As cópias de um grafo de geometria (spec 049, US3): o nó que põe uma cópia em cada ponto — a referência na CPU, a
// definição e o plano dos atributos.

/** Gira `v` pelo quatérnio `q` (x, y, z, w). */
function turn(q: readonly number[], v: readonly number[]): number[] {
    const cross = (a: readonly number[], b: readonly number[]): number[] => [
        a[1]! * b[2]! - a[2]! * b[1]!,
        a[2]! * b[0]! - a[0]! * b[2]!,
        a[0]! * b[1]! - a[1]! * b[0]!,
    ];
    const t = cross(q, v).map((x) => 2 * x);
    const u = cross(q, t);
    return v.map((x, j) => x + q[3]! * t[j]! + u[j]!);
}

describe('referência das cópias (spec 049, T041)', () => {
    it('os ângulos de Euler valem em x, depois y, depois z', () => {
        const quarter = Math.PI / 2;
        // Um quarto de volta em x leva +y a +z; depois um quarto em y leva +z a +x.
        const v = turn(eulerQuaternion([quarter, quarter, 0]), [0, 1, 0]);
        expect(v.map((x) => Math.round(x * 1e9) / 1e9 + 0)).toEqual([1, 0, 0]);
    });

    it('o alinhamento leva +y à normal, pelo menor giro', () => {
        for (const n of [
            [1, 0, 0],
            [0, 0, -1],
            [0, 1, 0],
            [0, -1, 0],
            [0.6, 0.8, 0],
        ] as const) {
            const v = turn(alignQuaternion(n), [0, 1, 0]);
            for (let j = 0; j < 3; j++) expect(v[j]).toBeCloseTo(n[j]!, 12);
        }
        expect(alignQuaternion([0, 1, 0]).map((x) => x + 0)).toEqual([0, 0, 0, 1]);
    });

    it('uma cópia por ponto selecionado, na ordem, com a peça, a rotação, a escala e o ponto de origem', () => {
        const points = [0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0];
        const out = reference(points, {
            piece: (e) => e.index + 0.7,
            scale: (e) => [1 + e.index, 1, 1],
            selection: (e) => (e.index === 1 ? 0 : 1),
        });
        expect(out.length / 12).toBe(2);
        // A segunda cópia vem do ponto 2: a peça 2 (a parte inteira), a escala (3, 1, 1), sem giro (a normal é +y).
        expect([...out.slice(12, 24)]).toEqual([2, 0, 0, 2, 0, 0, 0, 1, 3, 1, 1, 2]);
        // Sem alinhar, a normal não entra.
        const flat = reference(points, {}, false);
        expect([...flat.slice(16, 20)]).toEqual([0, 0, 0, 1]);
        const aligned = reference(points, {});
        const up = turn([...aligned.slice(16, 20)], [0, 1, 0]);
        expect(up.map((x) => Math.round(x * 1e9) / 1e9 + 0)).toEqual([1, 0, 0]);
    });
});

describe('set.instanceOnPoints (spec 049, T032 e T033)', () => {
    it('a porta de cópias tem o domínio de cópia; a definição tem as quatro regras e a contagem da GPU', () => {
        expect(INSTANCES.domains).toEqual({ instance: 'instances' });
        const node = instanceOnPoints();
        expect(node).toBe(nodes.set.instanceOnPoints);
        expect(Object.keys(node.inputs)).toEqual([
            'points',
            'piece',
            'rotation',
            'scale',
            'selection',
        ]);
        expect(node.counts).toEqual({ 'instances.instances': 'gpu' });
        expect(node.capacity({ values: {}, input: () => 40 })).toEqual({
            'instances.instances': 40,
        });
    });

    const graph = (place: ReturnType<typeof instanceOnPoints>, extra: Record<string, never> = {}) =>
        new NodeGraph({
            nodes: {
                g: nodes.set.grid,
                h: storeAttribute('slope', 'f32'),
                pts: meshToPoints('vertices'),
                rocks: place,
                out: nodes.set.meshOutput,
                ...extra,
            },
            links: [
                ['g.mesh', 'h.mesh'],
                ['h.mesh', 'pts.mesh'],
                ['pts.points', 'rocks.points'],
                ['h.mesh', 'out.mesh'],
            ],
        });

    it('os atributos levados entram no layout por cópia, e a cópia tem o buffer deles', () => {
        const g = graph(instanceOnPoints([{ name: 'slope', type: 'f32' }]));
        const p = compileSetGraph(g, (n) => g.node(n).values);
        expect(p.attributes.all().map((a) => `${a.domain}.${a.name}:${a.type}`)).toEqual([
            'point.slope:f32',
            'instance.slope:f32',
        ]);
        const rocks = p.nodes.find((n) => n.id === 'rocks')!;
        expect(rocks.attributeOutputs.get('instances.instance')!.key).toBe(
            'rocks.instances.@instance',
        );
        expect(rocks.attributeInputs.get('points.point')!.key).toBe('h.mesh.@point');
    });

    it('levar um atributo que os pontos não têm é recusado na montagem, com o nome do nó e do atributo', () => {
        const g = graph(instanceOnPoints([{ name: 'wet', type: 'f32' }]));
        expect(() => compileSetGraph(g, (n) => g.node(n).values)).toThrow(NodeGraphError);
        expect(() => compileSetGraph(g, (n) => g.node(n).values)).toThrow(/rocks.*wet/);
    });

    it('um atributo por cópia pode ser guardado por regra e lido adiante', () => {
        const g = new NodeGraph({
            nodes: {
                g: nodes.set.grid,
                pts: meshToPoints('vertices'),
                rocks: instanceOnPoints(),
                tone: storeAttribute('tone', 'f32', 'instance', 'instances'),
                again: storeAttribute('twice', 'f32', 'instance', 'instances'),
                rd: attribute('tone', 'f32', 'instance').with({}),
                out: nodes.set.meshOutput,
            },
            links: [
                ['g.mesh', 'pts.mesh'],
                ['pts.points', 'rocks.points'],
                ['rocks.instances', 'tone.instances'],
                ['tone.instances', 'again.instances'],
                ['rd.value', 'again.value'],
                ['g.mesh', 'out.mesh'],
            ],
        });
        const p = compileSetGraph(g, (n) => g.node(n).values);
        expect(p.attributes.domain('instance').map((a) => a.name)).toEqual(['tone', 'twice']);
        expect(p.attributes.schema('point')).toBeUndefined();
        expect(AttributeLayout.empty.schema('instance')).toBeUndefined();
    });

    it('o registro refaz o nó pelo nome, com os atributos levados', () => {
        const carried = instanceOnPoints([
            { name: 'slope', type: 'f32' },
            { name: 'kind', type: 'i32' },
        ]);
        expect(carried.name).toBe('set.instanceOnPoints.carry.slope.f32.kind.i32');
        expect(defaultNodeRegistry.get(carried.name)).toBe(carried);
        expect(defaultNodeRegistry.get('set.instanceOnPoints')).toBe(instanceOnPoints());
        expect(defaultNodeRegistry.get('set.instanceOnPoints.carry.slope')).toBeUndefined();
        expect(defaultNodeRegistry.get('set.storeAttribute.instances.instance.tone.f32')).toBe(
            storeAttribute('tone', 'f32', 'instance', 'instances'),
        );
    });
});
