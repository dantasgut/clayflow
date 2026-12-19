import { describe, expect, it } from 'vitest';
import type { AttributeRead, AttributeSpec } from '../AttributeLayout';
import { compileSetGraph } from '../compileSetGraph';
import { NodeGraph } from '../NodeGraph';
import { NodeGraphError } from '../NodeGraphError';
import { defineSetNode, type SetNodeInstance } from '../SetNode';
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
