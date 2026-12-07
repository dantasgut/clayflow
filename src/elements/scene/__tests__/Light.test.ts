import { describe, expect, it } from 'vitest';
import { Light, LIGHT_SHAPE, LIGHT_VISIBLE } from '../Light';
import { DirectionalLight } from '../DirectionalLight';
import { PointLight } from '../PointLight';
import { SpotLight } from '../SpotLight';
import { RectLight } from '../RectLight';

describe('a fonte de uma luz (spec 042)', () => {
    it('o schema do pool tem o campo `source` depois de `axis`', () => {
        // Arrange + Act
        const fields = [...Light.schema.fields.keys()];

        // Assert
        // Spec 044: o bloco da posição em duas partes vem por último.
        expect(fields.slice(-3)).toEqual(['axis', 'source', 'block']);
        expect(Light.schema.stride % 16).toBe(0);
    });

    it('a fonte sem medida não tem área nem a marca de visível', () => {
        // Arrange + Act
        const source = Light.source(0, 0, LIGHT_SHAPE.sphere, true);

        // Assert
        expect(source).toEqual([0, 0, LIGHT_SHAPE.none, 0]);
    });

    it('a medida negativa vale zero', () => {
        expect(Light.source(-1, -2, LIGHT_SHAPE.disc, true)).toEqual([0, 0, LIGHT_SHAPE.none, 0]);
    });

    it('a direcional sem disco fica como hoje: sem área', () => {
        // Arrange + Act
        const light = new DirectionalLight();

        // Assert
        expect(light.data.source).toEqual([0, 0, LIGHT_SHAPE.none, 0]);
    });

    it('a direcional com o raio angular é um disco visível', () => {
        // Arrange + Act
        const light = new DirectionalLight({ angularRadius: 0.004675 });

        // Assert
        expect(light.data.source).toEqual([0.004675, 0, LIGHT_SHAPE.disc, LIGHT_VISIBLE]);
    });

    it('a pontual e a de foco com raio são esferas; `visible: false` tira a marca', () => {
        // Arrange + Act
        const point = new PointLight({ radius: 0.05 });
        const spot = new SpotLight({ radius: 0.1, visible: false });

        // Assert
        expect(point.data.source).toEqual([0.05, 0, LIGHT_SHAPE.sphere, LIGHT_VISIBLE]);
        expect(spot.data.source).toEqual([0.1, 0, LIGHT_SHAPE.sphere, 0]);
    });

    it('a pontual e a de foco sem raio ficam como hoje: sem área', () => {
        expect(new PointLight().data.source).toEqual([0, 0, LIGHT_SHAPE.none, 0]);
        expect(new SpotLight().data.source).toEqual([0, 0, LIGHT_SHAPE.none, 0]);
    });

    it('a retangular leva as meias medidas e a forma de retângulo', () => {
        // Arrange + Act
        const light = new RectLight({ size: [2, 1] });

        // Assert
        expect(light.data.source).toEqual([1, 0.5, LIGHT_SHAPE.rect, LIGHT_VISIBLE]);
    });
});
