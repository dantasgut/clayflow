import { describe, expect, it } from 'vitest';
import { AreaLight } from '../AreaLight';
import { LIGHT_SHAPE, LIGHT_VISIBLE } from '../Light';
import { RectLight } from '../RectLight';

// A luz de área com a forma por parâmetro (spec 042, T008): o que vai ao campo `source` de cada forma, a validação das
// medidas com erro explícito e a `RectLight` como a de retângulo.

describe('AreaLight — a forma da fonte por parâmetro', () => {
    it('retângulo (o padrão): as meias medidas em `source`, a normal e o eixo da largura unitários', () => {
        const light = new AreaLight({
            size: [0.8, 0.5],
            direction: [0, -2, 0, 0],
            right: [3, 1, 0],
        });
        expect(light.shape).toBe('rect');
        expect(light.data.kind).toBe(3);
        expect(light.data.source).toEqual([0.4, 0.25, LIGHT_SHAPE.rect, LIGHT_VISIBLE]);
        expect(light.data.direction).toEqual([0, -1, 0, 0]);
        // O eixo da largura: `right` sem a parte ao longo da normal.
        expect(light.data.axis).toEqual([1, 0, 0, 0]);
    });

    it('disco e esfera: o raio em `source[0]`, a forma em `source[2]`', () => {
        const disc = new AreaLight({ shape: 'disc', radius: 0.3 });
        expect(disc.shape).toBe('disc');
        expect(disc.data.source).toEqual([0.3, 0, LIGHT_SHAPE.disc, LIGHT_VISIBLE]);
        const sphere = new AreaLight({ shape: 'sphere', radius: 0.2, visible: false });
        expect(sphere.shape).toBe('sphere');
        expect(sphere.data.source).toEqual([0.2, 0, LIGHT_SHAPE.sphere, 0]);
        // O raio padrão.
        expect(new AreaLight({ shape: 'disc' }).data.source[0]).toBe(0.5);
    });

    it('a medida de outra forma é erro, não outra forma em silêncio', () => {
        expect(() => new AreaLight({ shape: 'rect', radius: 0.3 })).toThrow(RangeError);
        expect(() => new AreaLight({ shape: 'disc', size: [1, 1] })).toThrow(/size.*disc/);
        expect(() => new AreaLight({ shape: 'sphere', size: [1, 1] })).toThrow(RangeError);
    });

    it('medida que não é positiva e finita é erro', () => {
        expect(() => new AreaLight({ size: [0, 1] })).toThrow(RangeError);
        expect(() => new AreaLight({ size: [1, -2] })).toThrow(RangeError);
        expect(() => new AreaLight({ shape: 'disc', radius: 0 })).toThrow(RangeError);
        expect(() => new AreaLight({ shape: 'sphere', radius: Number.NaN })).toThrow(RangeError);
        expect(() => new AreaLight({ shape: 'sphere', radius: Infinity })).toThrow(RangeError);
    });

    it('a `RectLight` é a `AreaLight` de retângulo, com os mesmos dados', () => {
        const values = {
            size: [1.2, 0.7] as const,
            position: [0.4, 1.2, 0, 1],
            direction: [0, -1, 0, 0],
            right: [1, 0, 0] as const,
            intensity: 5,
            castShadow: true,
        };
        const rect = new RectLight(values);
        expect(rect).toBeInstanceOf(AreaLight);
        expect(rect.shape).toBe('rect');
        expect(rect.data).toEqual(new AreaLight({ ...values, shape: 'rect' }).data);
        expect(rect.data.castShadow).toBe(1);
        expect(rect.data.intensity).toBe(5);
    });

    it('a contribuição ao desenho é a integral dos lobos sobre a forma, uma para todas as formas', () => {
        const rect = new RectLight().getSceneContributions();
        const disc = new AreaLight({ shape: 'disc' }).getSceneContributions();
        expect(disc).toEqual(rect);
        expect(rect).toHaveLength(1);
    });
});
