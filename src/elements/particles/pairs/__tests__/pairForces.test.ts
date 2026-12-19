import { describe, expect, it } from 'vitest';
import {
    minImage,
    pairReferenceForce,
    pairReferenceKinetic,
    pairReferenceLattice,
    pairReferenceStep,
    radialDistribution,
    seededGaussian,
    type PairReferenceEntry,
} from '../../reference/pairForces';

// As interações prontas e o passo de Verlet na referência de 64 bits (spec 047, T084): a mesma representação dos
// programas da GPU (`pair_builtin.wgsl`, `pair_forces.wgsl`), que o smoke `molecules` compara com ela.

const LJ: PairReferenceEntry = { lennardJones: { epsilon: 1.5, sigma: 0.9, cutoff: 2.5 } };
const ELECTRIC: PairReferenceEntry = { coulomb: { constant: 2, cutoff: 3 } };

/** A derivada numérica da energia do par ao longo de `r` (a força é o seu negativo). */
function slope(entry: PairReferenceEntry, qa: number, qb: number, d: number): number {
    const h = 1e-6;
    const at = (x: number): number => pairReferenceForce(entry, qa, qb, [x, 0, 0]).energy;
    return (at(d + h) - at(d - h)) / (2 * h);
}

describe('pares: a referência de 64 bits (spec 047, T084)', () => {
    it('Lennard-Jones: a força é o gradiente da energia, que vale zero no corte e −ε (mais o deslocamento) no mínimo', () => {
        for (const d of [0.95, 1.0, 1.3, 2.0, 2.45]) {
            const pair = pairReferenceForce(LJ, 0, 0, [d, 0, 0]);
            expect(pair.force[0]).toBeCloseTo(-slope(LJ, 0, 0, d), 5);
            expect(Math.abs(pair.force[1])).toBe(0);
        }
        expect(pairReferenceForce(LJ, 0, 0, [2.5 - 1e-9, 0, 0]).energy).toBeCloseTo(0, 6);
        expect(pairReferenceForce(LJ, 0, 0, [2.5, 0, 0])).toEqual({ force: [0, 0, 0], energy: 0 });
        // No mínimo (2^⅙·σ) a energia é −ε, menos o deslocamento do corte.
        const c6 = (0.9 / 2.5) ** 6;
        const shift = 4 * 1.5 * c6 * (c6 - 1);
        const bottom = pairReferenceForce(LJ, 0, 0, [2 ** (1 / 6) * 0.9, 0, 0]);
        expect(bottom.energy).toBeCloseTo(-1.5 - shift, 10);
        expect(Math.abs(bottom.force[0])).toBeLessThan(1e-9);
        // A força em `a` aponta de `b` para `a` na repulsão: `r` vai de `b` até `a`.
        expect(pairReferenceForce(LJ, 0, 0, [0, 0.8, 0]).force[1]).toBeGreaterThan(0);
        expect(pairReferenceForce(LJ, 0, 0, [0, -0.8, 0]).force[1]).toBeLessThan(0);
    });

    it('a força elétrica de curto alcance: k·q_a·q_b/r², repulsiva entre cargas iguais, com a energia zero no corte', () => {
        const same = pairReferenceForce(ELECTRIC, 1, 3, [2, 0, 0]);
        expect(same.force[0]).toBeCloseTo((2 * 1 * 3) / 4, 12);
        expect(same.energy).toBeCloseTo(2 * 3 * (1 / 2 - 1 / 3), 12);
        expect(pairReferenceForce(ELECTRIC, 1, -3, [2, 0, 0]).force[0]).toBeLessThan(0);
        expect(pairReferenceForce(ELECTRIC, 1, 3, [1.4, 0, 0]).force[0]).toBeCloseTo(
            -slope(ELECTRIC, 1, 3, 1.4),
            5,
        );
        expect(pairReferenceForce(ELECTRIC, 1, 3, [3 - 1e-9, 0, 0]).energy).toBeCloseTo(0, 7);
        // As duas interações no mesmo par somam-se.
        const both = pairReferenceForce({ ...LJ, ...ELECTRIC }, 1, 3, [1.2, 0, 0]);
        expect(both.energy).toBeCloseTo(
            pairReferenceForce(LJ, 0, 0, [1.2, 0, 0]).energy
                + pairReferenceForce(ELECTRIC, 1, 3, [1.2, 0, 0]).energy,
            12,
        );
    });

    it('a imagem mais próxima e a distribuição de distâncias de um gás sem estrutura', () => {
        expect(minImage(4.6, 10)).toBeCloseTo(4.6, 12);
        expect(minImage(5.4, 10)).toBeCloseTo(-4.6, 12);
        expect(minImage(-9.5, 10)).toBeCloseTo(0.5, 12);
        // Pontos sorteados por igual na caixa: g(r) ≈ 1 em toda faixa.
        const gaussian = seededGaussian(1);
        const side = 8;
        const points = new Float64Array(3 * 1500);
        // A gaussiana dobrada na caixa várias vezes fica uniforme (o desvio é bem maior que o lado).
        for (let k = 0; k < points.length; k++) {
            const x = 50 * gaussian();
            points[k] = x - side * Math.floor(x / side);
        }
        const g = radialDistribution(points, side, 4, 8);
        for (const value of g.slice(1)) expect(Math.abs(value - 1)).toBeLessThan(0.08);
    });

    it('o Verlet de velocidade conserva a energia e o termostato leva à temperatura alvo', () => {
        const entry: PairReferenceEntry = { lennardJones: { epsilon: 1, sigma: 1, cutoff: 2.5 } };
        const system = pairReferenceLattice(4, 0.6, 1.0, entry, 9);
        const n = 64;
        const total = (): number => pairReferenceKinetic(system) + system.potential;
        const e0 = total();
        let drift = 0;
        for (let k = 0; k < 600; k++) {
            pairReferenceStep(system, 0.004);
            drift = Math.max(drift, Math.abs(total() - e0));
        }
        // A energia por partícula oscila na 4ª casa (o erro do passo), sem deriva.
        expect(drift / n).toBeLessThan(2e-3);
        // O momento total segue nulo (as forças dos pares se cancelam).
        for (let c = 0; c < 3; c++) {
            let p = 0;
            for (let i = 0; i < n; i++) p += system.velocities[3 * i + c]!;
            expect(Math.abs(p)).toBeLessThan(1e-9);
        }
        // Com o termostato, a temperatura média vai à alvo (2·K / 3N).
        const gaussian = seededGaussian(4);
        let mean = 0;
        const SAMPLES = 3000;
        for (let k = 0; k < 400 + SAMPLES; k++) {
            pairReferenceStep(system, 0.004, { friction: 3, energy: 1.6, gaussian });
            if (k >= 400) mean += (2 * pairReferenceKinetic(system)) / (3 * n) / SAMPLES;
        }
        expect(Math.abs(mean / 1.6 - 1)).toBeLessThan(0.06);
    });
});
