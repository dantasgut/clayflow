import { describe, expect, it } from 'vitest';
import type { AttributeRead, AttributeSpec } from '../AttributeLayout';
import { compileSetGraph } from '../compileSetGraph';
import { NodeGraph } from '../NodeGraph';
import { NodeGraphError } from '../NodeGraphError';
import { FieldType } from '../../descriptors/FieldType';
import { StructSchema } from '../../descriptors/StructSchema';
import { wgslModule } from '../../shaders/WgslModule';
import { POINT_PARAMS } from '../../shaders/WgslPoint';
import { attributeTag } from '../compileSetGraph';
import { defineNode } from '../NodeDefinition';
import { defineSetNode, setPointInput, setType, type SetNodeInstance } from '../SetNode';
import { NUMS, sink, source } from './probeSetGraph';

// O layout dos atributos de um grafo de conjunto (spec 049, T005): a união do que os nós guardam, e a conferência de
// que todo atributo lido foi guardado antes, num fio que chega ao nó.

const idle = (): SetNodeInstance => ({ update() {}, record() {}, dispose() {} });

/** Um nó que passa o conjunto adiante, guardando e lendo os atributos dados. */
const pass = (
    name: string,
    stores: readonly AttributeSpec[],
    reads: readonly AttributeRead[] = [],
) =>
    defineSetNode({
        name: `probe.${name}`,
        inputs: { in: NUMS },
        outputs: { out: NUMS },
        capacity: (c) => ({ 'out.values': c.input('in', 'values') }),
        counts: { 'out.values': { same: 'in.values' } },
        attributes: { stores, reads },
        create: idle,
    });

/** Um nó que junta dois conjuntos (a contagem é da GPU). */
const join = defineSetNode({
    name: 'probe.join',
    inputs: { a: NUMS, b: NUMS },
    outputs: { out: NUMS },
    capacity: (c) => ({ 'out.values': c.input('a', 'values') + c.input('b', 'values') }),
    counts: { 'out.values': 'gpu' },
    attributes: { remaps: ['out'] },
    create: idle,
});

const none = () => ({});

const slope: AttributeSpec = { name: 'slope', type: 'f32', domain: 'point' };
const biome: AttributeSpec = { name: 'biome', type: 'i32', domain: 'point' };

describe('compileSetGraph — atributos (spec 049, T005)', () => {
    it('o layout do grafo é a união do que os nós guardam', () => {
        const g = new NodeGraph({
            nodes: {
                src: source.with({ n: 8 }),
                a: pass('storeSlope', [slope]),
                b: pass('storeBiome', [biome]),
                snk: sink,
            },
            links: [
                ['src.out', 'a.in'],
                ['a.out', 'b.in'],
                ['b.out', 'snk.in'],
            ],
        });
        const plan = compileSetGraph(g, (id) => (id === 'src' ? { n: 8 } : none()));
        expect(plan.attributes.domain('point').map((x) => x.name)).toEqual(['biome', 'slope']);
        const at = (id: string) => [...plan.nodes.find((n) => n.id === id)!.available.get('out')!];
        expect(at('src')).toEqual([]);
        expect(at('a')).toEqual(['point.slope']);
        expect(at('b').sort()).toEqual(['point.biome', 'point.slope']);
    });

    it('um grafo sem atributos tem o layout vazio', () => {
        const g = new NodeGraph({
            nodes: { src: source.with({ n: 8 }), snk: sink },
            links: [['src.out', 'snk.in']],
        });
        expect(compileSetGraph(g, () => ({ n: 8 })).attributes.isEmpty).toBe(true);
    });

    it('ler um atributo guardado antes, no fio que chega ao nó, passa', () => {
        const g = new NodeGraph({
            nodes: {
                src: source.with({ n: 8 }),
                a: pass('storeSlope2', [slope]),
                r: pass('readSlope', [], [{ name: 'slope', domain: 'point' }]),
                snk: sink,
            },
            links: [
                ['src.out', 'a.in'],
                ['a.out', 'r.in'],
                ['r.out', 'snk.in'],
            ],
        });
        expect(() => compileSetGraph(g, () => ({ n: 8 }))).not.toThrow();
    });

    it('recusa a leitura de um atributo que ninguém guardou antes, dizendo o nó e o atributo', () => {
        const g = new NodeGraph({
            nodes: {
                src: source.with({ n: 8 }),
                r: pass('readEarly', [], [{ name: 'slope', domain: 'point' }]),
                a: pass('storeLate', [slope]),
                snk: sink,
            },
            links: [
                ['src.out', 'r.in'],
                ['r.out', 'a.in'],
                ['a.out', 'snk.in'],
            ],
        });
        const act = () => compileSetGraph(g, () => ({ n: 8 }));
        expect(act).toThrow(NodeGraphError);
        expect(act).toThrow(/'r'.*'slope'.*point/);
    });

    it('recusa a leitura no domínio errado', () => {
        const g = new NodeGraph({
            nodes: {
                src: source.with({ n: 8 }),
                a: pass('storeSlope3', [slope]),
                r: pass('readFace', [], [{ name: 'slope', domain: 'face' }]),
                snk: sink,
            },
            links: [
                ['src.out', 'a.in'],
                ['a.out', 'r.in'],
                ['r.out', 'snk.in'],
            ],
        });
        expect(() => compileSetGraph(g, () => ({ n: 8 }))).toThrow(/slope.*face/);
    });

    it('quem junta dois fios tem os atributos dos dois', () => {
        const g = new NodeGraph({
            nodes: {
                s1: source.with({ n: 4 }),
                s2: source.with({ n: 4 }),
                a: pass('storeSlope4', [slope]),
                b: pass('storeBiome4', [biome]),
                j: join,
                r: pass(
                    'readBoth',
                    [],
                    [
                        { name: 'slope', domain: 'point' },
                        { name: 'biome', domain: 'point' },
                    ],
                ),
                snk: sink,
            },
            links: [
                ['s1.out', 'a.in'],
                ['s2.out', 'b.in'],
                ['a.out', 'j.a'],
                ['b.out', 'j.b'],
                ['j.out', 'r.in'],
                ['r.out', 'snk.in'],
            ],
        });
        const plan = compileSetGraph(g, (id) =>
            id.startsWith('s') && id.length === 2 ? { n: 4 } : none(),
        );
        expect([...plan.nodes.find((n) => n.id === 'j')!.available.get('out')!].sort()).toEqual([
            'point.biome',
            'point.slope',
        ]);
        expect(plan.nodes.find((n) => n.id === 'j')!.definition.attributes.remaps).toEqual(['out']);
    });

    it('recusa o mesmo nome guardado com tipos diferentes por dois nós', () => {
        const g = new NodeGraph({
            nodes: {
                src: source.with({ n: 8 }),
                a: pass('storeF32', [slope]),
                b: pass('storeVec', [{ name: 'slope', type: 'vec3f', domain: 'point' }]),
                snk: sink,
            },
            links: [
                ['src.out', 'a.in'],
                ['a.out', 'b.in'],
                ['b.out', 'snk.in'],
            ],
        });
        expect(() => compileSetGraph(g, () => ({ n: 8 }))).toThrow(/slope.*f32.*vec3f/);
    });

    it('o mapa de origem só vale para porta de saída', () => {
        expect(() =>
            defineSetNode({
                name: 'probe.badRemap',
                inputs: { in: NUMS },
                outputs: { out: NUMS },
                attributes: { remaps: ['in'] },
                create: idle,
            }),
        ).toThrow(/mapa de origem.*'in'/);
    });
});

// Os buffers de atributos nas portas (spec 049, T011): o tipo de porta diz qual conjunto é o de cada domínio.

const ElementSchema = new StructSchema('ProbeElement', { v: FieldType.f32 });
const GEO = setType(
    'probeGeo',
    { points: ElementSchema, faces: ElementSchema },
    { point: 'points', face: 'faces' },
);

const geoSource = defineSetNode({
    name: 'probe.geoSource',
    outputs: { out: GEO },
    capacity: () => ({ 'out.points': 100, 'out.faces': 50 }),
    create: idle,
});

/** Guarda `slope` por ponto na própria geometria da entrada. */
const geoStore = defineSetNode({
    name: 'probe.geoStore',
    inputs: { in: GEO },
    outputs: { out: GEO },
    through: { out: 'in' },
    attributes: { stores: [slope] },
    create: idle,
});

/** Só lê: a geometria passa. */
const geoPass = defineSetNode({
    name: 'probe.geoPass',
    inputs: { in: GEO },
    outputs: { out: GEO },
    through: { out: 'in' },
    create: idle,
});

/** Muda a quantidade de elementos (mapa de origem). */
const geoRemap = defineSetNode({
    name: 'probe.geoRemap',
    inputs: { in: GEO },
    outputs: { out: GEO },
    capacity: (c) => ({
        'out.points': 4 * c.input('in', 'points'),
        'out.faces': 4 * c.input('in', 'faces'),
    }),
    counts: { 'out.points': 'gpu', 'out.faces': 'gpu' },
    attributes: { remaps: ['out'] },
    create: idle,
});

const geoSink = defineSetNode({ name: 'probe.geoSink', inputs: { in: GEO }, create: idle });

describe('compileSetGraph — os buffers de atributos (spec 049, T011)', () => {
    const build = () =>
        compileSetGraph(
            new NodeGraph({
                nodes: { src: geoSource, st: geoStore, ps: geoPass, rm: geoRemap, snk: geoSink },
                links: [
                    ['src.out', 'st.in'],
                    ['st.out', 'ps.in'],
                    ['ps.out', 'rm.in'],
                    ['rm.out', 'snk.in'],
                ],
            }),
            none,
        );
    const node = (plan: ReturnType<typeof build>, id: string) =>
        plan.nodes.find((n) => n.id === id)!;

    it('a geometria que só passa usa os mesmos conjuntos da entrada, sem buffer novo', () => {
        const plan = build();
        expect(node(plan, 'st').outputs.get('out.points')).toBe(
            node(plan, 'src').outputs.get('out.points'),
        );
        expect(node(plan, 'ps').outputs.get('out.faces')).toBe(
            node(plan, 'src').outputs.get('out.faces'),
        );
    });

    it('só o domínio com atributos ganha buffer; a capacidade e o registro de contagem são os do conjunto do domínio', () => {
        const plan = build();
        const src = node(plan, 'src');
        const attrs = src.attributeOutputs.get('out.point')!;
        expect(attrs.schema).toBe(plan.attributes.schema('point'));
        expect(attrs.capacity).toBe(100);
        expect(attrs.slot).toBe(src.outputs.get('out.points')!.slot);
        // Nenhum nó guarda por face: sem buffer nesse domínio.
        expect(src.attributeOutputs.has('out.face')).toBe(false);
        expect(plan.sets).toContain(attrs);
    });

    it('quem guarda tem buffer próprio; quem só passa usa o da entrada; quem muda a quantidade tem próprio', () => {
        const plan = build();
        const [src, st, ps, rm] = ['src', 'st', 'ps', 'rm'].map((id) => node(plan, id));
        expect(st!.attributeInputs.get('in.point')).toBe(src!.attributeOutputs.get('out.point'));
        expect(st!.attributeOutputs.get('out.point')).not.toBe(
            src!.attributeOutputs.get('out.point'),
        );
        expect(ps!.attributeOutputs.get('out.point')).toBe(st!.attributeOutputs.get('out.point'));
        const remapped = rm!.attributeOutputs.get('out.point')!;
        expect(remapped).not.toBe(ps!.attributeOutputs.get('out.point'));
        expect(remapped.capacity).toBe(400);
        expect(remapped.slot).toBe(rm!.outputs.get('out.points')!.slot);
    });

    it('sem atributos no grafo, nenhum buffer a mais', () => {
        const plan = compileSetGraph(
            new NodeGraph({
                nodes: { src: geoSource, snk: geoSink },
                links: [['src.out', 'snk.in']],
            }),
            none,
        );
        expect(plan.sets).toHaveLength(2);
        expect(plan.nodes[0]!.attributeOutputs.size).toBe(0);
    });

    it('a porta que passa adiante tem de ser saída e a entrada do mesmo tipo', () => {
        expect(() =>
            defineSetNode({
                name: 'probe.badThrough',
                inputs: { in: NUMS },
                outputs: { out: GEO },
                through: { out: 'in' },
                create: idle,
            }),
        ).toThrow(/passa adiante 'in'/);
    });

    it('o domínio de um tipo tem de nomear um conjunto dele', () => {
        expect(() => setType('bad', { points: ElementSchema }, { face: 'faces' })).toThrow(
            /'faces'/,
        );
    });
});

// A regra ligada a um nó lê atributos pelas marcas dos nós de ponto dela (spec 049, T009).

const readSlope = defineNode({
    name: 'probe.readSlope',
    outputs: { value: 'f32' },
    code: wgslModule({
        name: 'probe_read_slope',
        source: 'fn probe_read_slope() -> f32 { return 0.0; }',
    }),
    fn: 'probe_read_slope',
    tags: [attributeTag('point', 'slope', 'f32')],
});

const readSlopeAsVector = defineNode({
    name: 'probe.readSlopeVec',
    outputs: { value: 'f32' },
    code: wgslModule({
        name: 'probe_read_slope_vec',
        source: 'fn probe_read_slope_vec() -> f32 { return 0.0; }',
    }),
    fn: 'probe_read_slope_vec',
    tags: [attributeTag('point', 'slope', 'vec3f')],
});

const ruleTarget = {
    name: 'probe_rule',
    required: { name: 'probe_rule_fn', params: [POINT_PARAMS], returns: 'f32', names: ['data'] },
    context: 'compute' as const,
    paramsAlias: 'ProbeRuleParams',
};
const ruleAt = {
    name: 'probe_rule_at',
    ready: wgslModule({
        name: 'probe_rule_ready',
        source: 'fn probe_rule() -> f32 { return 0.0; }',
    }),
};

const geoRule = defineSetNode({
    name: 'probe.geoRule',
    inputs: { in: GEO, rule: setPointInput(ruleTarget, ruleAt, 'probe_rule') },
    outputs: { out: GEO },
    through: { out: 'in' },
    create: idle,
});

describe('compileSetGraph — a regra que lê atributos (spec 049, T009)', () => {
    const graph = (reader: typeof readSlope, stored: boolean) =>
        new NodeGraph({
            nodes: {
                src: geoSource,
                ...(stored ? { st: geoStore } : {}),
                rl: geoRule,
                rd: reader.with({}),
                snk: geoSink,
            },
            links: [
                ...(stored
                    ? ([
                          ['src.out', 'st.in'],
                          ['st.out', 'rl.in'],
                      ] as const)
                    : ([['src.out', 'rl.in']] as const)),
                ['rd.value', 'rl.rule'],
                ['rl.out', 'snk.in'],
            ],
        });

    it('passa quando o atributo foi guardado antes no fio', () => {
        expect(() => compileSetGraph(graph(readSlope, true), none)).not.toThrow();
    });

    it('recusa quando ninguém guardou o atributo', () => {
        // Sem nó que guarde `slope`, o nó de teste que guarda fica de fora e o layout não o tem.
        expect(() => compileSetGraph(graph(readSlope, false), none)).toThrow(/'rl'.*'slope'/);
    });

    it('recusa a leitura com o tipo errado', () => {
        expect(() => compileSetGraph(graph(readSlopeAsVector, true), none)).toThrow(/vec3f.*f32/);
    });
});
