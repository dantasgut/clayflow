import { describe, expect, it } from 'vitest';
import { GRAVITY } from '../reference/shallowWater';
import {
    equilibriumSlopeVariance,
    slopeVariance,
    depthFactor,
    dispersion,
    dispersionDerivative,
    peakPeriod,
    phaseSpeed,
    significantHeight,
    spreading,
    variance,
    waveNumber,
    waveSpectrum,
    type SeaState,
} from '../reference/spectrum';

// A referência do espectro do mar (spec 050, fase D).

const sea: SeaState = { wind: 10, fetch: 100_000, depth: 2000 };

describe('o espectro de vento', () => {
    it('a variância é a da forma do JONSWAP, e o período de pico segue a lei de pista', () => {
        // A integral da forma do JONSWAP (Yamaguchi, 1984): m₀ ≈ α g² ωp⁻⁴ (0,06533 γ^0,8015 + 0,13467), com γ = 3,3.
        const chi = (GRAVITY * sea.fetch) / (sea.wind * sea.wind);
        const alpha = 0.076 * Math.pow(chi, -0.22);
        const wp = (2 * Math.PI) / peakPeriod(sea);
        const shape = 0.06533 * Math.pow(3.3, 0.8015) + 0.13467;
        const m0 = (alpha * GRAVITY * GRAVITY * shape) / wp ** 4;
        expect(Math.abs(variance(sea) - m0) / m0).toBeLessThan(0.03);
        // Hasselmann et al. (1973): o pico em 3,5 (g / U) (g F / U²)^(−0,33) Hz.
        const fp = ((3.5 * GRAVITY) / sea.wind) * Math.pow(chi, -0.33);
        expect(Math.abs(peakPeriod(sea) * fp - 1)).toBeLessThan(0.05);
        // Vento de 10 m/s em 100 km de pista: um mar de cerca de 2 m de altura significativa e 6 s de período.
        expect(significantHeight(sea)).toBeGreaterThan(1.6);
        expect(significantHeight(sea)).toBeLessThan(2.4);
    });

    it('mais vento e mais pista dão mar maior e de período mais longo', () => {
        const stronger = { ...sea, wind: 20 };
        expect(significantHeight(stronger)).toBeGreaterThan(1.5 * significantHeight(sea));
        expect(peakPeriod({ ...sea, fetch: 400_000 })).toBeGreaterThan(peakPeriod(sea));
    });

    it('a água rasa tira energia das ondas longas', () => {
        expect(depthFactor(0.3, 2000)).toBe(1);
        expect(depthFactor(0.3, 5)).toBeLessThan(0.05);
        expect(significantHeight({ ...sea, depth: 4 })).toBeLessThan(0.6 * significantHeight(sea));
    });

    it('o espalhamento em direção integra 1 e concentra a energia na direção do vento', () => {
        for (const omega of [0.7, 1.0, 1.6, 3.0]) {
            let sum = 0;
            const n = 4000;
            for (let i = 0; i < n; i++) {
                const theta = -Math.PI + ((i + 0.5) * 2 * Math.PI) / n;
                sum += (spreading(sea, omega, theta) * 2 * Math.PI) / n;
            }
            expect(sum).toBeCloseTo(1, 3);
            expect(spreading(sea, omega, 0)).toBeGreaterThan(spreading(sea, omega, Math.PI / 2));
        }
    });

    it('a energia no plano dos números de onda integra a mesma variância', () => {
        // A integral de S(kx, kz) em coordenadas polares, com a mesma faixa de frequências.
        let sum = 0;
        const [nk, nt] = [3000, 180];
        const [k0, k1] = [1e-3, 60];
        for (let i = 0; i < nk; i++) {
            // Passo geométrico em k.
            const a = k0 * Math.pow(k1 / k0, i / nk);
            const b = k0 * Math.pow(k1 / k0, (i + 1) / nk);
            const k = 0.5 * (a + b);
            for (let j = 0; j < nt; j++) {
                const theta = -Math.PI + ((j + 0.5) * 2 * Math.PI) / nt;
                sum +=
                    waveSpectrum(sea, k * Math.cos(theta), k * Math.sin(theta))
                    * k
                    * (b - a)
                    * ((2 * Math.PI) / nt);
            }
        }
        expect(Math.abs(sum - variance(sea)) / variance(sea)).toBeLessThan(0.02);
    });
});

describe('a relação de dispersão', () => {
    it('em água funda ω² = g k; em água rasa a velocidade é √(g h)', () => {
        expect(dispersion(0.5, 5000) ** 2).toBeCloseTo(GRAVITY * 0.5, 9);
        expect(phaseSpeed(0.001, 2)).toBeCloseTo(Math.sqrt(GRAVITY * 2), 4);
    });

    it('o número de onda é a inversa da dispersão, e a derivada confere com a diferença finita', () => {
        for (const depth of [1, 10, 1000])
            for (const omega of [0.4, 1.2, 3]) {
                const k = waveNumber(omega, depth);
                expect(dispersion(k, depth)).toBeCloseTo(omega, 9);
                const d =
                    (dispersion(k * 1.0001, depth) - dispersion(k * 0.9999, depth)) / (k * 0.0002);
                expect(dispersionDerivative(k, depth)).toBeCloseTo(d, 5);
            }
    });

    it('a variância das inclinações acima do pico é a do espectro de equilíbrio, (α / 2) ln(hi / lo)', () => {
        const sea = { wind: 9, fetch: 150_000, depth: 2000 };
        // As faixas das cascatas menores do mar padrão (0,96 a 9,35 e 9,35 a 183 rad/m).
        for (const [lo, hi] of [
            [0.96, 9.35],
            [9.35, 183],
        ] as const) {
            const exact = slopeVariance(sea, lo, hi);
            const closed = equilibriumSlopeVariance(sea, lo, hi);
            expect(Math.abs(closed - exact) / exact).toBeLessThan(0.03);
        }
        // Do pico para cima a forma fechada fica a menos de 25 % (o realce do pico e a subida até ele ficam de fora).
        const all = slopeVariance(sea, 0.01, 183);
        expect(Math.abs(equilibriumSlopeVariance(sea, 0.01, 183) - all) / all).toBeLessThan(0.25);
    });
});
