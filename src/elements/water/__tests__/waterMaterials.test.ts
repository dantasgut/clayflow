import { describe, expect, it } from 'vitest';
import { freshWater } from '../fresh';
import { seaWater } from '../sea';

// Os materiais da água ampla (spec 050): a folha que a luz das fontes atravessa em linha reta declara o meio do
// próprio material — o índice da interface e a extinção da transmissão.

describe('materiais da água ampla: o meio que a luz atravessa em linha reta', () => {
    it('a água doce declara o índice e a absorção da cor em 1 m', () => {
        // Arrange / Act
        const straight = freshWater().straightLight;
        // Assert
        expect(straight?.ior).toBe(1.333);
        expect(straight?.extinction[0]).toBeCloseTo(-Math.log(0.55), 12);
        expect(straight?.extinction[1]).toBeCloseTo(-Math.log(0.78), 12);
        expect(straight?.extinction[2]).toBeCloseTo(-Math.log(0.62), 12);
    });

    it('a água doce com outra cor e profundidade declara a absorção delas', () => {
        // Arrange / Act
        const straight = freshWater({ ior: 1.3, color: [0.5, 0.5, 0.5], depth: 4 }).straightLight;
        // Assert
        expect(straight?.ior).toBe(1.3);
        expect(straight?.extinction[0]).toBeCloseTo(Math.LN2 / 4, 12);
    });

    it('o mar declara a absorção mais o espalhamento do meio', () => {
        // Arrange / Act
        const pure = seaWater().straightLight;
        const murky = seaWater({ scatter: [0.1, 0.2, 0.3] }).straightLight;
        // Assert: o padrão é o espalhamento da água pura.
        expect(pure?.ior).toBe(1.34);
        expect(pure?.extinction[0]).toBeCloseTo(-Math.log(0.64) + 0.000927, 12);
        expect(murky?.extinction[2]).toBeCloseTo(-Math.log(0.98) + 0.3, 12);
    });
});
