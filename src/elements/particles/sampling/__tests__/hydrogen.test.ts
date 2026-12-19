import { describe, expect, it } from 'vitest';
import {
    hydrogenCheck,
    hydrogenEnergy,
    hydrogenMeanRadius,
    hydrogenNorm,
    hydrogenPsi,
    hydrogenRadialDensity,
    laguerre,
    legendreOverSine,
} from '../../reference/hydrogen';

// As funções de onda do hidrogênio na referência de 64 bits (spec 047, T105): as formas fechadas conhecidas, a
// normalização, a ortogonalidade e a distribuição radial.

/** O ponto de raio r, ângulo polar θ e azimute φ. */
const at = (r: number, theta: number, phi: number): number[] => [
    r * Math.sin(theta) * Math.cos(phi),
    r * Math.sin(theta) * Math.sin(phi),
    r * Math.cos(theta),
];

/** A integral de f(r, θ, φ)·r²·senθ numa grade (ponto médio). */
function integrate(f: (x: number[]) => number, reach: number): number {
    const NR = 240;
    const NT = 48;
    const NP = 48;
    let sum = 0;
    for (let i = 0; i < NR; i++) {
        const r = ((i + 0.5) * reach) / NR;
        for (let j = 0; j < NT; j++) {
            const theta = ((j + 0.5) * Math.PI) / NT;
            let ring = 0;
            for (let k = 0; k < NP; k++) ring += f(at(r, theta, ((k + 0.5) * 2 * Math.PI) / NP));
            sum += ring * r * r * Math.sin(theta);
        }
    }
    return (sum * reach * Math.PI * 2 * Math.PI) / (NR * NT * NP);
}

describe('hidrogênio: a referência de 64 bits (spec 047, T101)', () => {
    it('as formas fechadas: 1s, 2s, 2p e 3d', () => {
        const x = at(1.7, 0.9, 2.1);
        const r = 1.7;
        const c = Math.cos(0.9);
        const s = Math.sin(0.9);
        expect(hydrogenPsi(1, 0, 0, x)[0]).toBeCloseTo(Math.exp(-r) / Math.sqrt(Math.PI), 12);
        expect(hydrogenPsi(2, 0, 0, x)[0]).toBeCloseTo(
            ((2 - r) * Math.exp(-r / 2)) / (4 * Math.sqrt(2 * Math.PI)),
            12,
        );
        expect(hydrogenPsi(2, 1, 0, x)[0]).toBeCloseTo(
            (r * Math.exp(-r / 2) * c) / (4 * Math.sqrt(2 * Math.PI)),
            12,
        );
        // 2p com m = 1: −(1/(8√π))·r·e^(−r/2)·senθ·e^(iφ).
        const [re, im] = hydrogenPsi(2, 1, 1, x);
        const amplitude = (-r * Math.exp(-r / 2) * s) / (8 * Math.sqrt(Math.PI));
        expect(re).toBeCloseTo(amplitude * Math.cos(2.1), 12);
        expect(im).toBeCloseTo(amplitude * Math.sin(2.1), 12);
        expect(hydrogenPsi(3, 2, 0, x)[0]).toBeCloseTo(
            (r * r * Math.exp(-r / 3) * (3 * c * c - 1)) / (81 * Math.sqrt(6 * Math.PI)),
            12,
        );
        // Y_l^(−m) = (−1)^m·conj(Y_l^m).
        const minus = hydrogenPsi(2, 1, -1, x);
        expect(minus[0]).toBeCloseTo(-re, 12);
        expect(minus[1]).toBeCloseTo(im, 12);
        // O raio de Bohr muda a escala: ψ(x; a) = a^(−3/2)·ψ(x/a; 1).
        const scaled = hydrogenPsi(
            3,
            1,
            1,
            x.map((v) => 2.5 * v),
            2.5,
        );
        const unit = hydrogenPsi(3, 1, 1, x);
        expect(scaled[0]).toBeCloseTo(unit[0] / 2.5 ** 1.5, 12);
        expect(scaled[1]).toBeCloseTo(unit[1] / 2.5 ** 1.5, 12);
    });

    it('os orbitais reais: 2p_x e 2p_y ao longo dos eixos, com lobos de sinais opostos', () => {
        const px = (x: number[]): number => hydrogenPsi(2, 1, 1, x, 1, true)[0];
        const py = (x: number[]): number => hydrogenPsi(2, 1, -1, x, 1, true)[0];
        const expected = (along: number, r: number): number =>
            (along * Math.exp(-r / 2)) / (4 * Math.sqrt(2 * Math.PI));
        const p = [0.8, -1.1, 0.4];
        const r = Math.hypot(...p);
        expect(px(p)).toBeCloseTo(expected(p[0]!, r), 12);
        expect(py(p)).toBeCloseTo(expected(p[1]!, r), 12);
        expect(px([1, 0, 0])).toBeCloseTo(-px([-1, 0, 0]), 14);
        expect(hydrogenPsi(2, 1, 1, p, 1, true)[1]).toBe(0);
        // No núcleo: só os estados s não se anulam.
        expect(hydrogenPsi(1, 0, 0, [0, 0, 0])[0]).toBeCloseTo(1 / Math.sqrt(Math.PI), 12);
        expect(hydrogenPsi(2, 1, 1, [0, 0, 0]).map(Math.abs)).toEqual([0, 0]);
        expect(Math.abs(hydrogenPsi(2, 1, 0, [0, 0, 0])[0])).toBe(0);
    });

    it('a normalização e a ortogonalidade', () => {
        const density = (n: number, l: number, m: number) => (x: number[]) => {
            const [re, im] = hydrogenPsi(n, l, m, x);
            return re * re + im * im;
        };
        expect(integrate(density(1, 0, 0), 30)).toBeCloseTo(1, 2);
        expect(integrate(density(2, 1, 1), 50)).toBeCloseTo(1, 2);
        expect(integrate(density(3, 2, -2), 80)).toBeCloseTo(1, 2);
        expect(integrate(density(4, 1, 0), 110)).toBeCloseTo(1, 2);
        // ⟨1s|2s⟩ = 0 e ⟨2p₀|3d₀⟩ = 0.
        const overlap =
            (a: [number, number, number], b: [number, number, number]) => (x: number[]) =>
                hydrogenPsi(...a, x)[0] * hydrogenPsi(...b, x)[0];
        expect(Math.abs(integrate(overlap([1, 0, 0], [2, 0, 0]), 50))).toBeLessThan(1e-3);
        expect(Math.abs(integrate(overlap([2, 1, 0], [3, 2, 0]), 80))).toBeLessThan(1e-3);
    });

    it('a distribuição radial: integra 1, tem o raio médio (a/2)·(3n² − l(l + 1)) e o pico do 1s no raio de Bohr', () => {
        for (const [n, l] of [
            [1, 0],
            [2, 1],
            [3, 2],
            [3, 0],
        ] as const) {
            const reach = 40 * n;
            const N = 20000;
            let total = 0;
            let mean = 0;
            for (let i = 0; i < N; i++) {
                const r = ((i + 0.5) * reach) / N;
                const p = hydrogenRadialDensity(n, l, r);
                total += (p * reach) / N;
                mean += (p * r * reach) / N;
            }
            expect(total).toBeCloseTo(1, 6);
            expect(mean).toBeCloseTo(hydrogenMeanRadius(n, l), 5);
        }
        expect(hydrogenRadialDensity(1, 0, 1)).toBeGreaterThan(hydrogenRadialDensity(1, 0, 0.95));
        expect(hydrogenRadialDensity(1, 0, 1)).toBeGreaterThan(hydrogenRadialDensity(1, 0, 1.05));
        // Com outro raio de Bohr o pico anda junto.
        expect(hydrogenRadialDensity(1, 0, 2, 2)).toBeGreaterThan(
            hydrogenRadialDensity(1, 0, 1.9, 2),
        );
        expect(hydrogenMeanRadius(2, 1, 3)).toBe(15);
    });

    it('os polinômios, a energia e a conferência dos números quânticos', () => {
        expect(laguerre(0, 3, 0.7)).toBe(1);
        expect(laguerre(1, 3, 0.7)).toBeCloseTo(4 - 0.7, 12);
        // L_2^1(x) = x²/2 − 3x + 3.
        expect(laguerre(2, 1, 0.7)).toBeCloseTo(0.245 - 2.1 + 3, 12);
        // P_2^0 = (3c² − 1)/2; P_2^1/senθ = −3c; P_2^2/sen²θ = 3.
        expect(legendreOverSine(2, 0, 0.3)).toBeCloseTo((3 * 0.09 - 1) / 2, 12);
        expect(legendreOverSine(2, 1, 0.3)).toBeCloseTo(-0.9, 12);
        expect(legendreOverSine(2, 2, 0.3)).toBeCloseTo(3, 12);
        expect(hydrogenEnergy(1)).toBe(-0.5);
        expect(hydrogenEnergy(2)).toBe(-0.125);
        expect(hydrogenNorm(1, 0, 0)).toBeCloseTo(2 / Math.sqrt(4 * Math.PI), 12);
        expect(() => hydrogenCheck(0, 0, 0)).toThrow(/n /);
        expect(() => hydrogenCheck(9, 0, 0)).toThrow(/n /);
        expect(() => hydrogenCheck(2, 2, 0)).toThrow(/l /);
        expect(() => hydrogenCheck(2, 1, 2)).toThrow(/m /);
        expect(() => hydrogenCheck(3, 2, -2)).not.toThrow();
    });
});
