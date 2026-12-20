import { describe, expect, it } from 'vitest';
import { compileSetGraph } from '../../../scene/graph/compileSetGraph';
import { NodeGraph } from '../../../scene/graph/NodeGraph';
import { defaultNodeRegistry, nodes } from '../../nodes';
import { storeAttribute } from '../../nodes/set/attributes';
import { meshOutputWith } from '../../nodes/set/output';
import { renderableRecord, RenderableSchema } from '../../scene/Renderable';
import { attributeChannels } from '../AttributeChannels';
import { GraphGeometry } from '../GraphGeometry';
import { VertexAttributesSchema } from '../VertexAttributesSchema';

// Os atributos por vértice que a geometria de um grafo leva até o material (spec 049, fase D): os canais, o descritor
// da geometria, o campo do registro de desenho e a saída do grafo que os grava.

describe('attributeChannels (spec 049, T028)', () => {
    it('um número ocupa um dos oito; um vetor ou cor, três seguidos no mesmo vec4', () => {
        const c = attributeChannels([
            { name: 'slope', type: 'f32' },
            { name: 'tint', type: 'color' },
            { name: 'flow', type: 'vec3f' },
            { name: 'wet', type: 'bool' },
        ]);
        expect(c.list.map((x) => [x.name, x.half, x.first, x.size])).toEqual([
            ['slope', 0, 0, 1],
            ['tint', 0, 1, 3],
            ['flow', 1, 0, 3],
            ['wet', 1, 3, 1],
        ]);
    });

    it('o nó do material lê o canal do atributo na amostra de superfície, na saída com o nome dele', () => {
        const c = attributeChannels([
            { name: 'slope', type: 'f32' },
            { name: 'tint', type: 'color' },
        ]);
        const g = new NodeGraph({
            nodes: { t: c.input('tint'), out: nodes.output.surfaceParams },
            links: [['t.tint', 'out.emissive']],
            output: 'out.value',
        });
        expect(JSON.stringify(g.node('t'))).toContain('attributes0.yzw');
        expect(() => c.input('nope')).toThrow(/nope.*slope, tint/);
    });

    it('recusa nome repetido e o que não cabe nos oito números', () => {
        expect(() =>
            attributeChannels([
                { name: 'a', type: 'f32' },
                { name: 'a', type: 'f32' },
            ]),
        ).toThrow(/duas vezes/);
        expect(() =>
            attributeChannels([
                { name: 'a', type: 'vec3f' },
                { name: 'b', type: 'vec3f' },
                { name: 'c', type: 'vec3f' },
            ]),
        ).toThrow(/'c' não cabe/);
        // Dois vetores e dois números cabem.
        expect(
            attributeChannels([
                { name: 'a', type: 'vec3f' },
                { name: 'b', type: 'vec3f' },
                { name: 'c', type: 'f32' },
                { name: 'd', type: 'i32' },
            ]).list,
        ).toHaveLength(4);
    });
});

describe('a geometria e a saída do grafo com atributos (spec 049, T028 e T029)', () => {
    const channels = attributeChannels([{ name: 'slope', type: 'f32' }]);

    it('a GraphGeometry com canais declara um registro por vértice no pool dos atributos; sem canais, não', () => {
        const plain = new GraphGeometry({ vertexCapacity: 16, indexCapacity: 30 });
        expect(plain.getDescriptors().some((d) => d.id === 'attributes')).toBe(false);
        const g = new GraphGeometry({
            vertexCapacity: 16,
            indexCapacity: 30,
            attributes: channels,
        });
        expect(g.getDescriptors().find((d) => d.id === 'attributes')).toMatchObject({
            role: 'storage-rw',
            schema: VertexAttributesSchema,
            storage: 'pool',
            upload: 'never',
            count: 16,
        });
        expect(VertexAttributesSchema.stride).toBe(32);
    });

    it('o registro de desenho leva o primeiro slot dos atributos da geometria, opcional', () => {
        expect(RenderableSchema.offsetOf('attributeSlot')).toBe(16);
        expect(renderableRecord.fields.attributeSlot).toEqual([
            GraphGeometry,
            'attributes',
            { optional: true },
        ]);
    });

    it('a saída com atributos lê os atributos dos canais; sem eles no grafo, a montagem recusa', () => {
        const out = meshOutputWith(channels);
        expect(out.name).toBe('set.meshOutput.attributes.slope.f32');
        expect(meshOutputWith(attributeChannels([{ name: 'slope', type: 'f32' }]))).toBe(out);
        expect(defaultNodeRegistry.get(out.name)).toBe(out);
        const ok = new NodeGraph({
            nodes: { g: nodes.set.grid, s: storeAttribute('slope', 'f32'), out },
            links: [
                ['g.mesh', 's.mesh'],
                ['s.mesh', 'out.mesh'],
            ],
        });
        expect(() => compileSetGraph(ok, (n) => ok.node(n).values)).not.toThrow();
        const bad = new NodeGraph({
            nodes: { g: nodes.set.grid, out },
            links: [['g.mesh', 'out.mesh']],
        });
        expect(() => compileSetGraph(bad, (n) => bad.node(n).values)).toThrow(/out.*slope/);
    });
});
