import { describe, expect, it } from 'vitest';
import type {
    EngineCore,
    IndirectBufferSpec,
    StorageBufferSpec,
} from '../../../scene/contracts/gpu';
import { AttributeLayout, type AttributeDomain } from '../../../scene/graph/AttributeLayout';
import { compileSetGraph } from '../../../scene/graph/compileSetGraph';
import { setDispatchOffset } from '../../../scene/graph/GraphFlow';
import { NodeGraph, graphArgument } from '../../../scene/graph/NodeGraph';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import type { SetNodeContext, SetNodeDefinition } from '../../../scene/graph/SetNode';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { specName, workHarness } from '../../gpu/__tests__/helpers/workHarness';
import { recordingFrame } from '../../physics/__tests__/helpers/recordingFrame';
import { nodes } from '../index';
import { attribute, convertDomain, storeAttribute } from '../set/attributes';
import { attributesLoader } from '../set/attributeShaders';

// Os nós de atributo (spec 049, US1): guardar o valor de uma regra como atributo e lê-lo adiante. O registro de cada
// domínio é gerado do layout do grafo; aqui se confere a montagem dos programas, os passes e o plano.

const counts: IndirectBufferSpec = {
    kind: 'buffer',
    subkind: 'indirect',
    discriminator: 'counts',
    byteSize: 8 * SetCountSchema.stride,
};

const storage = (discriminator: string): StorageBufferSpec => ({
    kind: 'buffer',
    subkind: 'storage',
    discriminator,
    byteSize: 1024,
});

/** Contexto falso: os conjuntos pelo nome, os buffers de atributos por `lado:porta.domínio` e o layout. */
function context(
    h: ReturnType<typeof workHarness>,
    layout: AttributeLayout,
    slots: Record<string, number>,
): SetNodeContext {
    const set = (side: string, port: string, name: string) => ({
        buffer: storage(`${side}:${port}.${name}`),
        capacity: 64,
        slot: slots[name] ?? 0,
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

function run(def: SetNodeDefinition, ctx: SetNodeContext) {
    const instance = def.create(ctx);
    instance.update();
    const rec = recordingFrame();
    instance.record(rec.frame);
    instance.dispose();
    return rec.passes.map((p) => [p.label, p.dispatches[0]]);
}

const layout = AttributeLayout.of([
    { name: 'slope', type: 'f32', domain: 'point' },
    { name: 'wet', type: 'bool', domain: 'point' },
    { name: 'tint', type: 'color', domain: 'face' },
]);

describe('set.storeAttribute (spec 049, T012)', () => {
    it('por ponto na malha: um despacho pelo registro dos vértices; carrega os atributos, guarda o campo e mantém os outros', () => {
        const h = workHarness();
        const store = storeAttribute('slope', 'f32');
        expect(run(store, context(h, layout, { vertices: 3, triangles: 4 }))).toEqual([
            ['set.storeAttribute', [-1, setDispatchOffset(3)]],
        ]);
        const source = sourceOf(h.core, 'n:store_pipeline');
        // O registro gerado do layout, com os dois atributos por ponto.
        expect(source).toMatch(/struct PointAttributes_[0-9a-f]{8} \{[^}]*slope: f32[^}]*wet: u32/);
        // As variáveis das regras, carregadas do elemento (o verdadeiro ou falso volta de `u32` como 1,0 ou 0,0).
        expect(source).toContain('var<private> attr_point_slope: f32;');
        expect(source).toContain('attr_point_wet = f32(a.wet != 0u);');
        // O contexto do vértice e o campo guardado; o resto do registro segue.
        expect(source).toContain('let position = vec3f(m.px, m.py, m.pz);');
        expect(source).toContain('var a = point_attributes_in[i];');
        expect(source).toContain('a.slope = store_attribute_value(position, normal, uv, i);');
        expect(source).toContain('point_attributes_out[i] = a;');
        // Sem regra ligada: o valor nulo.
        expect(source).toMatch(/fn store_attribute_value\([^)]*\) -> f32 \{\s*return 0\.0;/);
    });

    it('o verdadeiro ou falso é guardado como u32', () => {
        const h = workHarness();
        run(storeAttribute('wet', 'bool'), context(h, layout, {}));
        expect(sourceOf(h.core, 'n:store_pipeline')).toContain(
            'a.wet = select(0u, 1u, store_attribute_value(position, normal, uv, i) > 0.5);',
        );
    });

    it('por face: o despacho é pelo registro dos triângulos, e a regra recebe o centro e a normal da face', () => {
        const h = workHarness();
        const store = storeAttribute('tint', 'color', 'face');
        expect(run(store, context(h, layout, { vertices: 3, triangles: 4 }))).toEqual([
            ['set.storeAttribute', [-1, setDispatchOffset(4)]],
        ]);
        const source = sourceOf(h.core, 'n:store_pipeline');
        expect(source).toContain('let position = (pa + pb + pc) / 3.0;');
        expect(source).toContain('let across = cross(pb - pa, pc - pa);');
        expect(source).toContain('var a = face_attributes_in[i];');
        expect(source).toMatch(/fn store_attribute_value\([^)]*\) -> vec3f/);
    });

    it('na nuvem de pontos: o contexto do ponto; por face é recusado', () => {
        const h = workHarness();
        const store = storeAttribute('slope', 'f32', 'point', 'points');
        expect(run(store, context(h, layout, { points: 5 }))).toEqual([
            ['set.storeAttribute', [-1, setDispatchOffset(5)]],
        ]);
        expect(sourceOf(h.core, 'n:store_pipeline')).toContain('let m = set_points_in[i];');
        expect(() => storeAttribute('tint', 'color', 'face', 'points')).toThrow(RangeError);
    });

    it('a mesma definição para o mesmo atributo; a geometria passa adiante sem cópia', () => {
        const a = storeAttribute('slope', 'f32');
        expect(storeAttribute('slope', 'f32')).toBe(a);
        expect(a.through).toEqual({ mesh: 'mesh' });
        expect(a.attributes.stores).toEqual([{ name: 'slope', type: 'f32', domain: 'point' }]);
    });

    it('o carregador gerado do layout compõe com as variáveis e o buffer de entrada', () => {
        const loader = attributesLoader(layout, 'point')!;
        const composed = composeWgsl(loader.module).spec.source;
        expect(composed).toContain('fn set_load_point_attributes(i: u32) {');
        expect(composed).toContain('attr_point_slope = a.slope;');
        expect(attributesLoader(layout, 'instance')).toBeUndefined();
        expect(attributesLoader(layout, 'point')).toBe(loader);
    });
});

describe('atributos no grafo (spec 049, T010–T012)', () => {
    const position = graphArgument('position');
    const build = (reads: boolean) =>
        new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [4, 4] }),
                p: position,
                len: nodes.math.length,
                store: storeAttribute('slope', 'f32'),
                ...(reads ? { rd: attribute('slope', 'f32').with({}), d: nodes.set.displace } : {}),
                out: nodes.set.meshOutput,
            },
            links: [
                ['g.mesh', 'store.mesh'],
                ['p.value', 'len.v'],
                ['len.value', 'store.value'],
                ...(reads
                    ? ([
                          ['store.mesh', 'd.mesh'],
                          ['rd.value', 'd.height'],
                          ['d.mesh', 'out.mesh'],
                      ] as const)
                    : ([['store.mesh', 'out.mesh']] as const)),
            ],
        });

    it('o plano tem o layout, o buffer próprio de quem guarda e a regra fundida com o contexto do elemento', () => {
        const g = build(false);
        const plan = compileSetGraph(g, (id) => g.node(id).values);
        expect(plan.attributes.domain('point').map((a) => a.name)).toEqual(['slope']);
        const store = plan.nodes.find((n) => n.id === 'store')!;
        const grid = plan.nodes.find((n) => n.id === 'g')!;
        expect(store.outputs.get('mesh.vertices')).toBe(grid.outputs.get('mesh.vertices'));
        expect(store.attributeInputs.get('mesh.point')).toBe(
            grid.attributeOutputs.get('mesh.point'),
        );
        expect(store.attributeOutputs.get('mesh.point')!.key).toBe('store.mesh.@point');
        const fused = store.points.get('value')!;
        expect(fused.module.source).toContain(
            'fn store_attribute_value(position: vec3f, normal: vec3f, uv: vec2f, index: u32) -> f32 {',
        );
    });

    it('a regra de outro nó lê o atributo guardado antes; o nó seguinte usa o buffer de quem guardou', () => {
        const g = build(true);
        const plan = compileSetGraph(g, (id) => g.node(id).values);
        const displace = plan.nodes.find((n) => n.id === 'd')!;
        expect(displace.attributeInputs.get('mesh.point')!.key).toBe('store.mesh.@point');
        // O deslocamento mantém a quantidade de elementos: os atributos seguem no mesmo buffer.
        expect(displace.attributeOutputs.get('mesh.point')!.key).toBe('store.mesh.@point');
        expect(displace.points.get('height')!.module.source).toContain('read_attr_point_slope()');
    });

    it('ler antes de guardar é recusado na montagem', () => {
        const g = new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [4, 4] }),
                rd: attribute('slope', 'f32').with({}),
                d: nodes.set.displace,
                store: storeAttribute('slope', 'f32'),
                out: nodes.set.meshOutput,
            },
            links: [
                ['g.mesh', 'd.mesh'],
                ['rd.value', 'd.height'],
                ['d.mesh', 'store.mesh'],
                ['store.mesh', 'out.mesh'],
            ],
        });
        expect(() => compileSetGraph(g, (id) => g.node(id).values)).toThrow(/'d'.*'slope'/);
    });
});

describe('set.setPosition (spec 049, T013 e T015)', () => {
    it('na malha: um despacho pelo registro dos vértices; prontos — a posição fica, sem deslocamento, todos selecionados', () => {
        const h = workHarness();
        expect(
            run(nodes.set.setPosition, context(h, AttributeLayout.empty, { vertices: 2 })),
        ).toEqual([['set.setPosition', [-1, setDispatchOffset(2)]]]);
        const source = sourceOf(h.core, 'n:position_pipeline');
        expect(source).toContain('if (set_position_selection(p, n, uv, i) > 0.5) {');
        expect(source).toContain(
            'q = set_position_position(p, n, uv, i) + set_position_offset(p, n, uv, i);',
        );
        expect(source).toMatch(/fn set_position_position\([^)]*\) -> vec3f \{\s*return position;/);
        expect(source).toMatch(
            /fn set_position_offset\([^)]*\) -> vec3f \{\s*return vec3f\(0\.0\);/,
        );
        expect(source).toMatch(/fn set_position_selection\([^)]*\) -> f32 \{\s*return 1\.0;/);
        // Sem atributos por ponto no grafo: o carregador pronto, que não lê nada.
        expect(source).toContain('fn set_load_point_attributes(i: u32) {}');
    });

    it('com atributos por ponto no grafo, o programa carrega os do vértice antes das regras', () => {
        const h = workHarness();
        run(nodes.set.setPosition, context(h, layout, { vertices: 2 }));
        const source = sourceOf(h.core, 'n:position_pipeline');
        expect(source).toContain('let a = point_attributes_in[i];');
        expect(source).toContain('attr_point_slope = a.slope;');
    });

    it('os triângulos são os da entrada, sem cópia; na nuvem de pontos o mesmo nó sobre os pontos', () => {
        expect(nodes.set.setPosition.shares).toEqual({ 'mesh.triangles': 'mesh.triangles' });
        expect(nodes.set.setPointsPosition.shares).toEqual({});
        const h = workHarness();
        run(nodes.set.setPointsPosition, context(h, AttributeLayout.empty, { points: 6 }));
        expect(sourceOf(h.core, 'n:position_pipeline')).toContain(
            'set_points_out[i] = SetPoint(q.x, q.y, q.z, m.nx, m.ny, m.nz);',
        );
    });
});

describe('set.convertDomain (spec 049, T012)', () => {
    const both = AttributeLayout.of([
        { name: 'heat', type: 'f32', domain: 'point' },
        { name: 'heat', type: 'f32', domain: 'face' },
        { name: 'flow', type: 'vec3f', domain: 'point' },
        { name: 'flow', type: 'vec3f', domain: 'face' },
    ]);

    it('de ponto para face: um despacho pelos triângulos, a média dos três vértices', () => {
        const h = workHarness();
        const node = convertDomain('heat', 'f32', 'point');
        expect(run(node, context(h, both, { vertices: 2, triangles: 5 }))).toEqual([
            ['set.convertDomain', [-1, setDispatchOffset(5)]],
        ]);
        const source = sourceOf(h.core, 'n:convert_pipeline');
        expect(source).toContain(
            'a.heat = (point_attributes_in[t.a].heat + point_attributes_in[t.b].heat + point_attributes_in[t.c].heat) / 3.0;',
        );
        expect(source).toContain('face_attributes_out[i] = a;');
        expect(node.attributes.stores).toEqual([{ name: 'heat', type: 'f32', domain: 'face' }]);
        expect(node.attributes.reads).toEqual([{ name: 'heat', domain: 'point' }]);
    });

    it('de face para ponto: zera a soma, soma por face em ponto fixo, divide por vértice', () => {
        const h = workHarness();
        const node = convertDomain('flow', 'vec3f', 'face');
        expect(run(node, context(h, both, { vertices: 2, triangles: 5 }))).toEqual([
            ['set.convertDomain.accumulate', [-1, setDispatchOffset(5)]],
            ['set.convertDomain', [-1, setDispatchOffset(2)]],
        ]);
        const source = sourceOf(h.core, 'n:convert_pipeline');
        expect(source).toContain('atomicAdd(&convert_accum[4u * k + 3u], 1i);');
        expect(source).toContain('let v = face_attributes_in[i].flow;');
        expect(source).toContain('point_attributes_out[i] = a;');
        expect(node.attributes.stores).toEqual([{ name: 'flow', type: 'vec3f', domain: 'point' }]);
    });

    it('no grafo: converter um atributo que ninguém guardou no domínio de origem é recusado', () => {
        const g = new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [4, 4] }),
                cv: convertDomain('heat', 'f32', 'face'),
                out: nodes.set.meshOutput,
            },
            links: [
                ['g.mesh', 'cv.mesh'],
                ['cv.mesh', 'out.mesh'],
            ],
        });
        expect(() => compileSetGraph(g, (id) => g.node(id).values)).toThrow(/'cv'.*'heat'.*face/);
    });
});

describe('primitivas e transformar (spec 049, T019 e T023)', () => {
    const capacity = (def: SetNodeDefinition, values: Record<string, number | number[]>) =>
        def.capacity({ values, input: () => 0 });

    it('as capacidades saem dos valores, com os mínimos', () => {
        expect(capacity(nodes.set.box, {})).toEqual({ 'mesh.vertices': 24, 'mesh.triangles': 12 });
        expect(capacity(nodes.set.sphere, { segments: 8, rings: 4 })).toEqual({
            'mesh.vertices': 45,
            'mesh.triangles': 64,
        });
        expect(capacity(nodes.set.sphere, { segments: 1, rings: 1 })).toEqual({
            'mesh.vertices': 12,
            'mesh.triangles': 12,
        });
        expect(capacity(nodes.set.cylinder, { segments: 8 })).toEqual({
            'mesh.vertices': 38,
            'mesh.triangles': 32,
        });
        expect(capacity(nodes.set.cylinder, { segments: 8, caps: 0 })).toEqual({
            'mesh.vertices': 18,
            'mesh.triangles': 16,
        });
        expect(capacity(nodes.set.cone, { segments: 8 })).toEqual(
            capacity(nodes.set.cylinder, { segments: 8 }),
        );
        expect(capacity(nodes.set.disc, { segments: 6 })).toEqual({
            'mesh.vertices': 8,
            'mesh.triangles': 6,
        });
    });

    it('cada primitiva é um despacho direto pelo maior entre vértices e triângulos', () => {
        const h = workHarness();
        const ctx = {
            ...context(h, AttributeLayout.empty, {}),
            values: () => ({ segments: 8, rings: 4 }),
        };
        expect(run(nodes.set.sphere, ctx)).toEqual([['set.sphere', [64, 256]]]);
        expect(sourceOf(h.core, 'n:sphere_pipeline')).toContain('fn sphere_main(');
    });

    it('o cone é o tronco de cone com o raio de cima zero', () => {
        const h = workHarness();
        const ctx = {
            ...context(h, AttributeLayout.empty, {}),
            values: () => ({ radius: 2, height: 3, segments: 8 }),
        };
        run(nodes.set.cone, ctx);
        const calls = (h.core.write as unknown as { mock: { calls: [unknown, ArrayBufferView][] } })
            .mock.calls;
        const params = calls.find(([spec]) =>
            ((spec as { discriminator?: string }).discriminator ?? '').startsWith('n:params:'),
        )![1];
        const words = new Float32Array(params.buffer, params.byteOffset, 5);
        // segments, caps (inteiros), radius_top, radius_bottom, height.
        expect([words[2], words[3], words[4]]).toEqual([0, 2, 3]);
    });

    it('transformar: um despacho pelo registro dos vértices; os triângulos são os da entrada', () => {
        const h = workHarness();
        expect(
            run(nodes.set.transform, context(h, AttributeLayout.empty, { vertices: 3 })),
        ).toEqual([['set.transform', [-1, setDispatchOffset(3)]]]);
        expect(nodes.set.transform.shares).toEqual({ 'mesh.triangles': 'mesh.triangles' });
    });
});
