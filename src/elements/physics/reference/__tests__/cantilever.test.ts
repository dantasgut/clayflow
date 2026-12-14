import { describe, expect, it } from 'vitest';
import { cantileverTip, lFrameTip, plateRigidity } from '../cantilever';

/** A flecha da ponta pela soma das cargas pontuais de `n` pedaços (P a² (3L − a) / 6EI cada). */
function pointLoads(load: number, length: number, bending: number, n: number): number {
    let tip = 0;
    for (let i = 0; i < n; i++) {
        const a = ((i + 0.5) * length) / n;
        const p = (load * length) / n;
        tip += (p * a * a * (3 * length - a)) / (6 * bending);
    }
    return tip;
}

describe('a viga em balanço (spec 045, T076)', () => {
    it('a carga uniforme é o limite das cargas pontuais', () => {
        const exact = cantileverTip(2, 0.7, 3);
        expect(pointLoads(2, 0.7, 3, 4000) / exact).toBeCloseTo(1, 5);
    });

    it('a rigidez de placa de uma chapa de 2 mm de E = 3 GPa e ν = 0,3', () => {
        expect(plateRigidity(3e9, 0.002, 0.3)).toBeCloseTo((3e9 * 8e-9) / (12 * 0.91), 9);
    });

    it('o quadro em L: sem o segundo braço, a viga; com torção infinitamente rígida, sem o termo dela', () => {
        expect(lFrameTip(1.5, 0.4, 0, 2, 1)).toBeCloseTo(cantileverTip(1.5, 0.4, 2), 12);
        const rigid = lFrameTip(1.5, 0.4, 0.3, 2, 1e30);
        const twist = lFrameTip(1.5, 0.4, 0.3, 2, 0.5) - rigid;
        expect(twist).toBeCloseTo(((1.5 * 0.09) / 2) * (0.4 / 0.5) * 0.3, 12);
        expect(rigid).toBeCloseTo(
            cantileverTip(1.5, 0.4, 2)
                + (1.5 * 0.3 * 0.4 ** 3) / (3 * 2)
                + cantileverTip(1.5, 0.3, 2),
            12,
        );
    });
});
