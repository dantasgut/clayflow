import { describe, expect, it } from 'vitest';
import { FieldType } from '../../descriptors/FieldType';
import { AttributeLayout } from '../AttributeLayout';
import { NodeGraphError } from '../NodeGraphError';

describe('AttributeLayout (spec 049, D2)', () => {
    it('junta os atributos por domínio, em ordem de nome, sem depender da ordem de declaração', () => {
        const a = AttributeLayout.of([
            { name: 'slope', type: 'f32', domain: 'point' },
            { name: 'biome', type: 'i32', domain: 'point' },
            { name: 'wet', type: 'bool', domain: 'face' },
        ]);
        const b = AttributeLayout.of([
            { name: 'wet', type: 'bool', domain: 'face' },
            { name: 'biome', type: 'i32', domain: 'point' },
            { name: 'slope', type: 'f32', domain: 'point' },
        ]);
        expect(a.domain('point').map((x) => x.name)).toEqual(['biome', 'slope']);
        expect(a.domain('face').map((x) => x.name)).toEqual(['wet']);
        expect(a.domain('instance')).toEqual([]);
        // O mesmo conjunto de atributos: o mesmo registro.
        expect(a.schema('point')).toBe(b.schema('point'));
        expect(a.schema('face')).toBe(b.schema('face'));
    });

    it('o registro gerado tem um campo por atributo; cor é vec3f e verdadeiro ou falso é u32', () => {
        const layout = AttributeLayout.of([
            { name: 'tint', type: 'color', domain: 'point' },
            { name: 'keep', type: 'bool', domain: 'point' },
            { name: 'flow', type: 'vec3f', domain: 'point' },
        ]);
        const schema = layout.schema('point')!;
        expect(schema.name).toMatch(/^PointAttributes_[0-9a-f]{8}$/);
        expect([...schema.fields.keys()]).toEqual(['flow', 'keep', 'tint']);
        expect(schema.fields.get('tint')).toBe(FieldType.vec3f);
        expect(schema.fields.get('keep')).toBe(FieldType.u32);
        expect(layout.schema('face')).toBeUndefined();
    });

    it('layouts diferentes dão registros diferentes', () => {
        const a = AttributeLayout.of([{ name: 'slope', type: 'f32', domain: 'point' }]);
        const b = AttributeLayout.of([{ name: 'slope', type: 'vec3f', domain: 'point' }]);
        expect(a.schema('point')!.name).not.toBe(b.schema('point')!.name);
    });

    it('o mesmo atributo declarado duas vezes conta uma; a união junta dois layouts', () => {
        const a = AttributeLayout.of([
            { name: 'slope', type: 'f32', domain: 'point' },
            { name: 'slope', type: 'f32', domain: 'point' },
        ]);
        expect(a.domain('point')).toHaveLength(1);
        const u = a.union(AttributeLayout.of([{ name: 'age', type: 'f32', domain: 'instance' }]));
        expect(u.all().map((x) => `${x.domain}.${x.name}`)).toEqual([
            'point.slope',
            'instance.age',
        ]);
        expect(AttributeLayout.empty.union(AttributeLayout.empty).isEmpty).toBe(true);
    });

    it('o mesmo nome em domínios diferentes são atributos diferentes', () => {
        const layout = AttributeLayout.of([
            { name: 'heat', type: 'f32', domain: 'point' },
            { name: 'heat', type: 'vec3f', domain: 'face' },
        ]);
        expect(layout.get('heat', 'point')?.type).toBe('f32');
        expect(layout.get('heat', 'face')?.type).toBe('vec3f');
        expect(layout.get('heat', 'instance')).toBeUndefined();
    });

    it('recusa o mesmo nome com tipos diferentes no mesmo domínio', () => {
        const act = () =>
            AttributeLayout.of([
                { name: 'slope', type: 'f32', domain: 'point' },
                { name: 'slope', type: 'vec3f', domain: 'point' },
            ]);
        expect(act).toThrow(NodeGraphError);
        expect(act).toThrow(/slope.*f32.*vec3f/);
    });

    it('recusa nome reservado e nome que não é identificador', () => {
        expect(() =>
            AttributeLayout.of([{ name: 'position', type: 'vec3f', domain: 'point' }]),
        ).toThrow(/reservado/);
        expect(() => AttributeLayout.of([{ name: 'a b', type: 'f32', domain: 'point' }])).toThrow(
            /identificador/,
        );
    });
});
