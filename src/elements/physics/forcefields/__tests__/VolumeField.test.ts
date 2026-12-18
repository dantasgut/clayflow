/**
 * O volume lido como campo de força (spec 047, T050): o que a função declara, os nós da grade no pool dos campos e o
 * que ela recusa.
 */
import { describe, expect, it } from 'vitest';
import { FogVolume } from '../../../media/FogVolume';
import { FieldFunction } from '../../../extension/FieldFunction';
import { VolumeField, VolumeFieldGridSchema } from '../VolumeField';

const fog = (): FogVolume =>
    new FogVolume({
        shape: { box: [2, 4, 2] },
        density: { grid: { size: [3, 5, 3], full: true } },
    });

describe('VolumeField (spec 047, T050)', () => {
    it('é uma função do ponto `field`: os parâmetros do autor e os que o estágio escreve', () => {
        const field = new VolumeField({ volume: fog(), strength: 2, lift: 0.01 });
        expect(field).toBeInstanceOf(FieldFunction);
        expect(field.values.strength).toBe(2);
        expect(field.values.lift).toBeCloseTo(0.01, 6);
        expect(field.values.ambient).toBe(293);
        // Antes de o estágio copiar a grade, a função não age.
        expect(field.values.ready).toBe(0);
        expect(Object.keys(field.params)).toEqual(
            expect.arrayContaining(['first', 'ready', 'size', 'block', 'center', 'extent']),
        );
        expect(field.code).toContain('volume_field_grid[data.first');
    });

    it('os nós da grade num pool próprio, escrito na GPU, além do registro dos parâmetros', () => {
        const field = new VolumeField({ volume: fog() });
        expect(field.nodes).toBe(45);
        const descriptors = field.getDescriptors();
        expect(descriptors).toHaveLength(2);
        expect(descriptors[1]).toMatchObject({
            id: 'grid',
            storage: 'pool',
            upload: 'never',
            count: 45,
            schema: VolumeFieldGridSchema,
        });
        expect(VolumeFieldGridSchema.stride).toBe(8);
    });

    it('recusa o volume sem grade', () => {
        expect(() => new VolumeField({ volume: new FogVolume() })).toThrow(/grade/);
    });
});
