import { describe, expect, it } from 'vitest';
import {
    GRAVITY,
    ritter,
    shallowAdvance,
    shallowField,
    shallowVolume,
    stoker,
} from '../reference/shallowWater';

// A referência das águas rasas (spec 050, fase F): as soluções conhecidas e o esquema contra elas (SC-007).

describe('as soluções conhecidas', () => {
    it('Ritter: a frente anda a 2√(g h0), a rarefação recua a √(g h0), e na barragem a profundidade é 4/9 de h0', () => {
        const h0 = 2;
        const c0 = Math.sqrt(GRAVITY * h0);
        expect(ritter(h0, 0, 1).h).toBeCloseTo((4 / 9) * h0, 12);
        expect(ritter(h0, 0, 1).u).toBeCloseTo((2 / 3) * c0, 12);
        expect(ritter(h0, 2 * c0 * 3 + 1e-9, 3).h).toBe(0);
        expect(ritter(h0, -c0 * 3 - 1e-9, 3).h).toBe(h0);
    });

    it('Stoker: o patamar conserva massa e momento no choque', () => {
        const { hm, um, s } = stoker(2, 0.5);
        expect(hm).toBeGreaterThan(0.5);
        expect(hm).toBeLessThan(2);
        // Rankine–Hugoniot: massa e momento através do choque.
        expect(s * (hm - 0.5)).toBeCloseTo(hm * um, 9);
        expect(s * hm * um).toBeCloseTo(hm * um * um + 0.5 * GRAVITY * (hm * hm - 0.25), 8);
    });
});

/** O erro médio da profundidade contra `exact`, relativo a `scale`, nas células de x em [from, to]. */
function depthError(
    field: ReturnType<typeof shallowField>,
    exact: (x: number) => number,
    from: number,
    to: number,
    scale: number,
): number {
    let [sum, n] = [0, 0];
    for (let i = 0; i < field.nx; i++) {
        const x = (i + 0.5 - field.nx / 2) * field.cell;
        if (x < from || x > to) continue;
        sum += Math.abs(field.h[i]! - exact(x));
        n++;
    }
    return sum / n / scale;
}

describe('o esquema contra as soluções conhecidas (SC-007)', () => {
    const N = 800;
    const CELL = 0.05;
    const dam = (left: number, right: number) =>
        shallowField(
            N,
            1,
            CELL,
            () => 0,
            (i) => (i < N / 2 ? left : right),
        );

    it('rompimento sobre fundo molhado (Stoker): o perfil e a posição do choque', () => {
        const field = dam(2, 0.5);
        const T = 1.5;
        shallowAdvance(field, T);
        const exact = stoker(2, 0.5);
        const error = depthError(field, (x) => exact.at(x, T).h, -15, 15, 2);
        expect(error).toBeLessThan(0.03);
        // O choque: onde a profundidade cruza a média entre o patamar e a direita.
        const half = 0.5 * (exact.hm + 0.5);
        let front = 0;
        for (let i = N - 1; i >= 0; i--)
            if (field.h[i]! > half) {
                front = (i + 0.5 - N / 2) * CELL;
                break;
            }
        expect(Math.abs(front - exact.s * T) / (exact.s * T)).toBeLessThan(0.03);
    });

    it('rompimento sobre fundo seco (Ritter): o perfil', () => {
        const field = dam(2, 0);
        const T = 1.2;
        shallowAdvance(field, T);
        const error = depthError(field, (x) => ritter(2, x, T).h, -15, 15, 2);
        expect(error).toBeLessThan(0.03);
    });

    it('a massa se conserva e a profundidade não fica negativa', () => {
        const field = dam(2, 0);
        const before = shallowVolume(field);
        shallowAdvance(field, 1.2);
        expect(Math.abs(shallowVolume(field) - before) / before).toBeLessThan(1e-12);
        expect(Math.min(...field.h)).toBeGreaterThanOrEqual(0);
    });

    it('o lago em repouso sobre fundo irregular não se move, com margem seca', () => {
        // Um fundo de colinas com ilhas acima da água (nível 1 m).
        const bed = (i: number, j: number): number =>
            0.6 + 0.7 * Math.sin(i * 0.37) * Math.cos(j * 0.29) + 0.2 * Math.sin(i * 1.3 + j * 0.9);
        const field = shallowField(48, 40, 0.5, bed, (i, j) => Math.max(0, 1 - bed(i, j)));
        const before = shallowVolume(field);
        for (let k = 0; k < 400; k++) shallowAdvance(field, 0.02);
        let fastest = 0;
        for (const v of field.u) fastest = Math.max(fastest, Math.abs(v));
        for (const v of field.w) fastest = Math.max(fastest, Math.abs(v));
        expect(fastest).toBeLessThan(1e-9);
        expect(Math.abs(shallowVolume(field) - before) / before).toBeLessThan(1e-12);
    });
});
