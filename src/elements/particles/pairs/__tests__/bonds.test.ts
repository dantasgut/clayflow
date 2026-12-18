import { describe, expect, it } from 'vitest';
import {
    angleOf,
    angleReference,
    bondReference,
    exclusionsReference,
    torsionOf,
    torsionReference,
    type BondReferenceResult,
} from '../../reference/bonds';

// As ligações na referência de 64 bits (spec 047, T096): a força de cada uma é o gradiente da energia dela.

type P = [number, number, number];

/** Confere as forças de `at(pontos)` contra a derivada numérica da energia e que somam zero. */
function checkGradient(points: P[], at: (p: P[]) => BondReferenceResult): void {
    const h = 1e-6;
    const { forces } = at(points);
    const total = [0, 0, 0];
    points.forEach((_, n) => {
        for (let k = 0; k < 3; k++) {
            const moved = (delta: number): number => {
                const copy = points.map((p) => [...p] as P);
                copy[n]![k]! += delta;
                return at(copy).energy;
            };
            expect(forces[n]![k]).toBeCloseTo(-(moved(h) - moved(-h)) / (2 * h), 5);
            total[k]! += forces[n]![k]!;
        }
    });
    for (const sum of total) expect(Math.abs(sum)).toBeLessThan(1e-9);
}

const A: P = [0.1, 0.9, -0.2];
const B: P = [0.0, 0.0, 0.1];
const C: P = [1.1, -0.2, 0.3];
const D: P = [1.4, 0.5, 1.2];

describe('ligações: a referência de 64 bits (spec 047, T096)', () => {
    it('distância: ½·k·(d − d₀)², a força ao longo da ligação e nula no repouso', () => {
        checkGradient([A, C], ([a, b]) => bondReference(a!, b!, 0.8, 30));
        const rest = bondReference([0, 0, 0], [0.8, 0, 0], 0.8, 30);
        expect(rest.energy).toBe(0);
        expect(Math.abs(rest.forces[0]![0])).toBe(0);
        // Esticada, puxa uma para a outra.
        const pulled = bondReference([0, 0, 0], [1, 0, 0], 0.8, 30);
        expect(pulled.energy).toBeCloseTo(0.5 * 30 * 0.04, 12);
        expect(pulled.forces[0]![0]).toBeCloseTo(6, 12);
        expect(pulled.forces[1]![0]).toBeCloseTo(-6, 12);
    });

    it('ângulo: ½·k·(θ − θ₀)² com o vértice no meio', () => {
        checkGradient([A, B, C], ([a, b, c]) => angleReference(a!, b!, c!, 1.9, 12));
        expect(angleOf([1, 0, 0], [0, 0, 0], [0, 2, 0])).toBeCloseTo(Math.PI / 2, 12);
        const rest = angleReference([1, 0, 0], [0, 0, 0], [0, 2, 0], Math.PI / 2, 12);
        expect(rest.energy).toBeCloseTo(0, 20);
        // Fechado demais, abre: a força em cada ponta afasta-a da outra.
        const closed = angleReference([1, 0, 0], [0, 0, 0], [0, 1, 0], 2, 12);
        expect(closed.forces[0]![1]).toBeLessThan(0);
        expect(closed.forces[2]![0]).toBeLessThan(0);
    });

    it('torção: k·(1 + cos(n·φ − φ₀)), com o ângulo de −π a π', () => {
        for (const n of [1, 2, 3])
            checkGradient([A, B, C, D], ([a, b, c, d]) =>
                torsionReference(a!, b!, c!, d!, 0.4, 2.5, n),
            );
        // Cis (as pontas do mesmo lado): φ = 0; trans: π.
        expect(torsionOf([0, 1, 0], [0, 0, 0], [1, 0, 0], [1, 1, 0])).toBeCloseTo(0, 12);
        expect(Math.abs(torsionOf([0, 1, 0], [0, 0, 0], [1, 0, 0], [1, -1, 0]))).toBeCloseTo(
            Math.PI,
            12,
        );
        expect(
            torsionReference([0, 1, 0], [0, 0, 0], [1, 0, 0], [1, 1, 0], 0, 2.5, 3).energy,
        ).toBeCloseTo(5, 12);
    });

    it('as exclusões derivadas: as partículas a até n ligações', () => {
        // Uma cadeia 0–1–2–3–4 e uma partícula solta.
        const bonds: [number, number][] = [
            [0, 1],
            [1, 2],
            [2, 3],
            [3, 4],
        ];
        expect(exclusionsReference(6, bonds, 1)).toEqual([[1], [0, 2], [1, 3], [2, 4], [3], []]);
        expect(exclusionsReference(6, bonds, 2)[0]).toEqual([1, 2]);
        expect(exclusionsReference(6, bonds, 3)[0]).toEqual([1, 2, 3]);
        expect(exclusionsReference(6, bonds, 3)[2]).toEqual([0, 1, 3, 4]);
        // Um anel não repete ninguém.
        expect(
            exclusionsReference(
                3,
                [
                    [0, 1],
                    [1, 2],
                    [2, 0],
                ],
                2,
            ),
        ).toEqual([
            [1, 2],
            [0, 2],
            [0, 1],
        ]);
    });
});
