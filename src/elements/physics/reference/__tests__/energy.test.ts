import { describe, expect, it } from 'vitest';
import {
    ellipticK,
    implicitEulerEnergyRatio,
    oscillatorEnergy,
    pendulumPeriod,
    bodyEnergy,
    dampedEnergyRatio,
    det3,
    edgeElasticEnergy,
    lcpDampingFactor,
    neoHookeanEnergy,
    particleEnergy,
    rotateInverse,
    substepEnergyRatio,
    positionDampingFactor,
} from '../energy';

type Vec = [number, number, number];

// Spec 037 — referência f64 da energia dos corpos rígidos.

const still = {
    invMass: 0.5,
    position: [0, 2, 0],
    velocity: [0, 0, 0],
    omega: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    inertiaInv: [1, 1, 1],
} as const;

describe('energia dos corpos rígidos (f64)', () => {
    it('translação e potencial: ½·m·|v|² e −m·g·x', () => {
        const e = bodyEnergy({ ...still, velocity: [3, 0, 4] }, [0, -9.81, 0]);
        expect(e.kinetic).toBeCloseTo(0.5 * 2 * 25, 12);
        expect(e.potential).toBeCloseTo(2 * 9.81 * 2, 12);
    });

    it('rotação: ½·Σ I_k·ω_k² no corpo; a orientação leva ω do mundo ao corpo', () => {
        // Inércia (1, 2, 4) no corpo; o corpo girado 90° em z: o x do mundo é o −y do corpo.
        const s = Math.SQRT1_2;
        const body = {
            ...still,
            omega: [1, 0, 0],
            inertiaInv: [1, 0.5, 0.25],
            rotation: [0, 0, s, s],
        } as const;
        const wc = rotateInverse(body.rotation, body.omega);
        expect(wc[0]).toBeCloseTo(0, 12);
        expect(wc[1]).toBeCloseTo(-1, 12);
        expect(bodyEnergy(body, [0, 0, 0]).kinetic).toBeCloseTo(0.5 * 2 * 1, 12);
    });

    it('eixo travado (inverso 0) não guarda energia de rotação; cinemático vale zero', () => {
        expect(
            bodyEnergy({ ...still, omega: [5, 0, 0], inertiaInv: [0, 1, 1] }, [0, 0, 0]).kinetic,
        ).toBe(0);
        expect(bodyEnergy({ ...still, invMass: 0, velocity: [1, 0, 0] }, [0, -9.81, 0])).toEqual({
            kinetic: 0,
            potential: 0,
        });
    });

    it('amortecimento do LCP: fator e^(−k·dt) por passo; a energia cai pelo quadrado', () => {
        expect(lcpDampingFactor(0.1, 1 / 60)).toBeCloseTo(Math.exp(-0.1 / 60), 15);
        expect(lcpDampingFactor(0, 1)).toBe(1);
        expect(dampedEnergyRatio(0.1, 1 / 60, 7)).toBeCloseTo(Math.exp((14 * 0.1) / 60), 12);
    });
});

describe('referência f64 da energia dos corpos moles (spec 037)', () => {
    it('partícula: ½·m·|v|² e −m·g·x', () => {
        expect(particleEnergy(2, [0, 3, 0], [1, 2, 2], [0, -9.81, 0])).toEqual({
            kinetic: 9,
            potential: 2 * 9.81 * 3,
        });
    });

    it('aresta do XPBD: ½·C²/α; α = 0 (rígida) sem energia', () => {
        expect(edgeElasticEnergy([0, 0, 0], [1.5, 0, 0], 1, 1e-3)).toBeCloseTo(125, 9);
        expect(edgeElasticEnergy([0, 0, 0], [0, 0.5, 0], 1, 1e-3)).toBeCloseTo(125, 9);
        expect(edgeElasticEnergy([0, 0, 0], [3, 0, 0], 1, 0)).toBe(0);
    });

    it('Neo-Hookean: zero em repouso; esticamento uniforme s pela fórmula fechada; a derivada é o P do P2G', () => {
        const I: [Vec, Vec, Vec] = [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
        ];
        expect(neoHookeanEnergy(I, 1e4, 2e4, 1e-3)).toBe(0);
        const s = 1.1;
        const scaled: [Vec, Vec, Vec] = [
            [s, 0, 0],
            [0, s, 0],
            [0, 0, s],
        ];
        const mu = 1e4;
        const lambda = 2e4;
        const ln = 3 * Math.log(s);
        expect(neoHookeanEnergy(scaled, mu, lambda, 2)).toBeCloseTo(
            2 * (0.5 * mu * (3 * s * s - 3) - mu * ln + 0.5 * lambda * ln * ln),
            6,
        );
        // ∂ψ/∂F₀₁ por diferença central contra P₀₁ = μ(F − F⁻ᵀ)₀₁ + λ·ln J·(F⁻ᵀ)₀₁ num F genérico.
        const F: [Vec, Vec, Vec] = [
            [1.1, 0.05, -0.02],
            [0.1, 0.95, 0.03],
            [0.0, -0.04, 1.02],
        ];
        const h = 1e-6;
        const bump = (d: number): [Vec, Vec, Vec] => [F[0], [F[1][0] + d, F[1][1], F[1][2]], F[2]];
        const numeric =
            (neoHookeanEnergy(bump(h), mu, lambda, 1) - neoHookeanEnergy(bump(-h), mu, lambda, 1))
            / (2 * h);
        // Entrada (linha 0, coluna 1) de F⁻ᵀ = cofator(0, 1)/J; F[1][0] é a linha 0 da coluna 1.
        const J = det3(F);
        const m = (r: number, c: number): number => F[c]![r]!;
        const cof01 = -(m(1, 0) * m(2, 2) - m(1, 2) * m(2, 0));
        const finvT01 = cof01 / J;
        const analytic = mu * (m(0, 1) - finvT01) + lambda * Math.log(J) * finvT01;
        expect(numeric).toBeCloseTo(analytic, 3);
    });

    it('amortecimento: max(1 − c·dt, 0) por substep, no XPBD e no FEM; a energia cai pelo quadrado', () => {
        expect(positionDampingFactor(0.05, 1 / 480)).toBeCloseTo(1 - 0.05 / 480, 15);
        expect(positionDampingFactor(0.05, 1 / 60)).toBeCloseTo(1 - 0.05 / 60, 15);
        expect(positionDampingFactor(120, 1 / 60)).toBe(0);
        expect(substepEnergyRatio(0.95, 2, 3)).toBeCloseTo(0.95 ** -12, 12);
    });
});

describe('o pêndulo e o oscilador amortecido (spec 045, T051)', () => {
    it('K(k): K(0) = π/2; K(sin 45°) pelo valor tabelado; o período tende ao de pequenas amplitudes', () => {
        expect(ellipticK(0)).toBeCloseTo(Math.PI / 2, 14);
        // K(1/√2) = Γ(1/4)²/(4·√π).
        expect(ellipticK(Math.SQRT1_2)).toBeCloseTo(1.854074677301372, 13);
        const small = 2 * Math.PI * Math.sqrt(1 / 9.81);
        expect(pendulumPeriod(1, 1, 1, 9.81, 1e-6)).toBeCloseTo(small, 10);
        // A 90°, o período é K(sin 45°)/(π/2) ≈ 1,18034 vezes o de pequenas amplitudes.
        expect(pendulumPeriod(1, 1, 1, 9.81, Math.PI / 2) / small).toBeCloseTo(1.180340599, 8);
    });

    it('o período contra a integração numérica do pêndulo (RK4 fino), a 60°', () => {
        const g = 9.81;
        const L = 0.8;
        let th = Math.PI / 3;
        let w = 0;
        const dt = 1e-5;
        const f = (a: number): number => -(g / L) * Math.sin(a);
        let t = 0;
        // Do ângulo máximo até cruzar zero: um quarto de período.
        while (th > 0) {
            const k1 = [w, f(th)];
            const k2 = [w + (dt / 2) * k1[1]!, f(th + (dt / 2) * k1[0]!)];
            const k3 = [w + (dt / 2) * k2[1]!, f(th + (dt / 2) * k2[0]!)];
            const k4 = [w + dt * k3[1]!, f(th + dt * k3[0]!)];
            const prev = th;
            th += (dt / 6) * (k1[0]! + 2 * k2[0]! + 2 * k3[0]! + k4[0]!);
            w += (dt / 6) * (k1[1]! + 2 * k2[1]! + 2 * k3[1]! + k4[1]!);
            t += th > 0 ? dt : (dt * prev) / (prev - th);
        }
        expect(4 * t).toBeCloseTo(pendulumPeriod(L * L, 1, L, g, Math.PI / 3), 4);
    });

    it('o oscilador: sem amortecimento a energia fica; com ele, cai e bate com a integração nos três regimes', () => {
        expect(oscillatorEnergy(2, 50, 0, 0.1, 3.7)).toBeCloseTo(0.5 * 50 * 0.01, 12);
        for (const c of [1, 2 * Math.sqrt(50 * 2), 40]) {
            // A integração (RK4 fino) do mesmo oscilador.
            let x = 0.1;
            let v = 0;
            const dt = 1e-4;
            const acc = (xx: number, vv: number): number => (-50 * xx - c * vv) / 2;
            for (let n = 0; n < 10000; n++) {
                const k1 = [v, acc(x, v)];
                const k2 = [
                    v + (dt / 2) * k1[1]!,
                    acc(x + (dt / 2) * k1[0]!, v + (dt / 2) * k1[1]!),
                ];
                const k3 = [
                    v + (dt / 2) * k2[1]!,
                    acc(x + (dt / 2) * k2[0]!, v + (dt / 2) * k2[1]!),
                ];
                const k4 = [v + dt * k3[1]!, acc(x + dt * k3[0]!, v + dt * k3[1]!)];
                x += (dt / 6) * (k1[0]! + 2 * k2[0]! + 2 * k3[0]! + k4[0]!);
                v += (dt / 6) * (k1[1]! + 2 * k2[1]! + 2 * k3[1]! + k4[1]!);
            }
            const integrated = 0.5 * 2 * v * v + 0.5 * 50 * x * x;
            expect(oscillatorEnergy(2, 50, c, 0.1, 1)).toBeCloseTo(integrated, 9);
        }
    });
});

describe('a dissipação de Euler implícito (spec 045, T051)', () => {
    it('a razão exata bate com o passo implícito do oscilador, passo a passo, e com o XPBD de uma mola', () => {
        const omega = 10;
        const h = 1 / 480;
        // O passo implícito: v₁ = v₀ − h·ω²·x₁, x₁ = x₀ + h·v₁.
        let x = 0.02;
        let v = 0;
        const energy = (): number => 0.5 * (v * v + omega * omega * x * x);
        const e0 = energy();
        for (let n = 0; n < 960; n++) {
            x = (x + h * v) / (1 + omega * omega * h * h);
            v = v - h * omega * omega * x;
        }
        expect(energy() / e0).toBeCloseTo(implicitEulerEnergyRatio(omega, h, 960), 12);
        // O XPBD de uma mola entre duas partículas (a mesma representação do solver): predição, o multiplicador
        // acumulado em 4 iterações, a velocidade pelo deslocamento.
        const m = 0.01;
        const w = 2 / m;
        const alpha = 1 / ((omega * omega) / w);
        const rest = 0.1;
        let a = 0;
        let b = rest + 0.02;
        let va = 0;
        let vb = 0;
        const springEnergy = (): number =>
            0.5 * m * (va * va + vb * vb) + (0.5 * (b - a - rest) ** 2) / alpha;
        const s0 = springEnergy();
        for (let n = 0; n < 960; n++) {
            let pa = a + h * va;
            let pb = b + h * vb;
            let lambda = 0;
            for (let it = 0; it < 4; it++) {
                const c = pb - pa - rest;
                const at = alpha / (h * h);
                const dl = (-c - at * lambda) / (w + at);
                lambda += dl;
                pa -= (1 / m) * dl;
                pb += (1 / m) * dl;
            }
            va = (pa - a) / h;
            vb = (pb - b) / h;
            a = pa;
            b = pb;
        }
        expect(springEnergy() / s0).toBeCloseTo(implicitEulerEnergyRatio(omega, h, 960), 10);
    });
});
