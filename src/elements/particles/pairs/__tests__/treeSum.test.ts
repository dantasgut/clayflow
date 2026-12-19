import { describe, expect, it } from 'vitest';
import { seededGaussian } from '../../reference/pairForces';
import { composeWgsl } from '../../../../scene/shaders/composeWgsl';
import { ElectricLongRange } from '../ElectricLongRange';
import { COULOMB } from '../pairTable';
import { pairTreeForce, pairTreeMoments } from '../shaders';
import {
    directField,
    ewaldField,
    momentField,
    treeField,
    treeMoments,
    treeOpens,
} from '../../reference/treeSum';

// A soma por árvore na referência de 64 bits (spec 047, T096): os momentos, o critério de abertura e o erro contra a
// soma direta.

/** `n` cargas de sinais alternados numa nuvem gaussiana de desvio `spread` em torno de `center`. */
function cloud(n: number, spread: number, center: number[], seed: number) {
    const gaussian = seededGaussian(seed);
    const positions = new Float64Array(3 * n);
    const charges = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        for (let k = 0; k < 3; k++) positions[3 * i + k] = center[k]! + spread * gaussian();
        charges[i] = (i % 2 === 0 ? 1 : -1) * (0.5 + (i % 5) * 0.25);
    }
    return { positions, charges };
}

/** O erro relativo médio quadrático de `field` contra `exact`. */
function relativeError(field: Float64Array, exact: Float64Array): number {
    let error = 0;
    let norm = 0;
    for (let k = 0; k < field.length; k++) {
        error += (field[k]! - exact[k]!) ** 2;
        norm += exact[k]! ** 2;
    }
    return Math.sqrt(error / norm);
}

describe('soma por árvore: a referência de 64 bits (spec 047, T096)', () => {
    it('os momentos: a carga total, o dipolo e o quadrupolo sem traço em torno do centro da caixa', () => {
        // Duas cargas opostas em x = ±0,5: sem carga total, dipolo 1 em x, sem quadrupolo.
        const pair = treeMoments([0.5, 0, 0, -0.5, 0, 0], [1, -1], [0, 1]);
        expect(pair.center).toEqual([0, 0, 0]);
        expect(pair.size).toBe(1);
        expect(pair.charge).toBe(0);
        expect(pair.dipole).toEqual([1, 0, 0]);
        expect(pair.quadrupole).toEqual([0, 0, 0, 0, 0, 0]);
        // Duas cargas iguais: carga 2, sem dipolo, quadrupolo 2·q·(3x² − d²) em xx.
        const same = treeMoments([0.5, 0, 0, -0.5, 0, 0], [1, 1], [0, 1]);
        expect(same.charge).toBe(2);
        expect(same.dipole).toEqual([0, 0, 0]);
        expect(same.quadrupole).toEqual([1, -0.5, -0.5, 0, 0, 0]);
        const [xx, yy, zz] = cloud(20, 1, [0, 0, 0], 2).positions.length
            ? treeMoments(
                  cloud(20, 1, [0, 0, 0], 2).positions,
                  cloud(20, 1, [0, 0, 0], 2).charges,
                  [0, 1, 2, 3, 4, 5, 6, 7],
              ).quadrupole
            : [0, 0, 0];
        expect(Math.abs(xx + yy + zz)).toBeLessThan(1e-12);
    });

    it('o campo dos momentos chega ao da soma direta com a distância: cada ordem a mais, um fator do tamanho sobre a distância', () => {
        const { positions, charges } = cloud(24, 0.3, [0, 0, 0], 3);
        const items = Array.from({ length: 24 }, (_, i) => i);
        const moments = treeMoments(positions, charges, items);
        const exactAt = (at: number[]): number[] => {
            const field = [0, 0, 0];
            for (const i of items) {
                const r = [0, 1, 2].map((k) => at[k]! - positions[3 * i + k]!);
                const d2 = r[0]! ** 2 + r[1]! ** 2 + r[2]! ** 2;
                for (let k = 0; k < 3; k++)
                    field[k]! += (charges[i]! * r[k]!) / (d2 * Math.sqrt(d2));
            }
            return field;
        };
        const errorAt = (distance: number): number => {
            const at = [distance * 0.6, distance * 0.64, distance * 0.48];
            return relativeError(
                Float64Array.from(momentField(moments, at).field),
                Float64Array.from(exactAt(at)),
            );
        };
        expect(errorAt(4)).toBeLessThan(2e-2);
        // O primeiro termo que falta é o octupolo, dois acima do dipolo (o que manda numa nuvem quase neutra): o erro
        // relativo cai com o quadrado da distância.
        expect(errorAt(16)).toBeLessThan(errorAt(4) / 10);
        // O potencial: a mesma série.
        const at = [6, 1, -2];
        let potential = 0;
        for (const i of items) {
            const r = [0, 1, 2].map((k) => at[k]! - positions[3 * i + k]!);
            potential += charges[i]! / Math.hypot(...r);
        }
        expect(momentField(moments, at).potential).toBeCloseTo(potential, 3);
    });

    it('o critério de abertura: o lado da caixa sobre a distância ao centro', () => {
        const moments = treeMoments([1, 0, 0, -1, 0, 0], [1, 1], [0, 1]);
        expect(treeOpens(moments, [3.9, 0, 0], 0.5)).toBe(true);
        expect(treeOpens(moments, [4.1, 0, 0], 0.5)).toBe(false);
        expect(treeOpens(moments, [4.1, 0, 0], 0.25)).toBe(true);
    });

    it('a soma por árvore contra a soma direta: o erro cai com o ângulo de abertura, e ângulo zero é a soma direta', () => {
        const { positions, charges } = cloud(600, 2, [1, -1, 0.5], 8);
        const exact = directField(positions, charges);
        const errors = [0.8, 0.5, 0.3].map((theta) => {
            const { field, visited } = treeField(positions, charges, theta);
            return { error: relativeError(field, exact), visited };
        });
        expect(errors[0]!.error).toBeLessThan(2e-2);
        expect(errors[1]!.error).toBeLessThan(errors[0]!.error / 2);
        expect(errors[2]!.error).toBeLessThan(errors[1]!.error / 2);
        expect(errors[2]!.error).toBeLessThan(1e-3);
        // Menos abertura, mais nós visitados.
        expect(errors[2]!.visited).toBeGreaterThan(errors[0]!.visited);
        expect(relativeError(treeField(positions, charges, 0).field, exact)).toBeLessThan(1e-12);
    });
});

describe('a força elétrica de longo alcance: o recurso, os programas e o caso periódico (spec 047, T093, T094)', () => {
    it('o recurso: a constante do SI, o ângulo 0,5 e o orçamento por padrão; os valores conferidos', () => {
        expect(new ElectricLongRange().data).toEqual({
            constant: COULOMB,
            openingAngle: 0.5,
            budget: 4096,
        });
        expect(
            new ElectricLongRange({ constant: 1, openingAngle: 0, budget: 10 }).data.openingAngle,
        ).toBe(0);
        expect(() => new ElectricLongRange({ openingAngle: 1.5 })).toThrow(/openingAngle/);
        expect(() => new ElectricLongRange({ budget: 0 })).toThrow(/budget/);
        expect(() => new ElectricLongRange({ constant: Number.NaN })).toThrow(/constant/);
    });

    it('os programas: o critério de abertura, o orçamento por imagem, as exclusões e o termo do dipolo', () => {
        const force = composeWgsl(pairTreeForce).spec.source;
        expect(force).toContain('size * size > theta * theta * dot(r, r)');
        expect(force).toContain('while (top > 0u && budget > 0u)');
        expect(force).toContain('atomicAdd(&pair_stats[PAIR_STAT_TREE_CUT], 1u)');
        expect(force).toContain('pair_exclusions[me.excl_first + n].other');
        expect(force).toContain('if (reach.x + reach.y + reach.z == 3)');
        const moments = composeWgsl(pairTreeMoments).spec.source;
        expect(moments).toContain('fn pair_moments_climb_main');
        expect(moments).toContain(
            'if (atomicAdd(&pair_moment_counters[node], 1u) == 0u) { return; }',
        );
    });

    it('a soma de Ewald: nula nos sítios de uma rede de sal, e igual à soma das imagens com o termo do dipolo', () => {
        // NaCl: 8 íons na célula cúbica de lado 2 — por simetria o campo em cada sítio é nulo.
        const salt: number[] = [];
        const signs: number[] = [];
        for (let x = 0; x < 2; x++)
            for (let y = 0; y < 2; y++)
                for (let z = 0; z < 2; z++) {
                    salt.push(x, y, z);
                    signs.push((x + y + z) % 2 === 0 ? 1 : -1);
                }
        for (const value of ewaldField(
            salt,
            signs,
            2,
            signs.map((_, i) => i),
        ))
            expect(Math.abs(value)).toBeLessThan(1e-6);
        // Uma caixa neutra ao acaso: a soma direta das imagens até três caixas para cada lado, mais o termo do
        // contorno condutor ((4π/3V)·M, com M o dipolo da caixa), dá a de Ewald.
        const side = 6;
        const { positions, charges } = cloud(24, 1, [3, 3, 3], 17);
        for (let i = 0; i < charges.length; i++) charges[i] = i % 2 === 0 ? 1 : -1;
        const groups = Array.from(charges, (_, i) => i);
        const exact = ewaldField(positions, charges, side, groups);
        const images = new Float64Array(exact.length);
        const total = [0, 0, 0];
        for (let i = 0; i < charges.length; i++)
            for (let k = 0; k < 3; k++) total[k]! += charges[i]! * positions[3 * i + k]!;
        expect(Math.abs(charges.reduce((a, b) => a + b, 0))).toBeLessThan(1e-12);
        const R = 3;
        for (let i = 0; i < charges.length; i++) {
            for (let j = 0; j < charges.length; j++)
                for (let a = -R; a <= R; a++)
                    for (let b = -R; b <= R; b++)
                        for (let c = -R; c <= R; c++) {
                            if (i === j && a === 0 && b === 0 && c === 0) continue;
                            const shift = [a, b, c];
                            const r = [0, 1, 2].map(
                                (k) =>
                                    positions[3 * i + k]!
                                    - positions[3 * j + k]!
                                    - shift[k]! * side,
                            );
                            const d2 = r[0]! ** 2 + r[1]! ** 2 + r[2]! ** 2;
                            for (let k = 0; k < 3; k++)
                                images[3 * i + k]! += (charges[j]! * r[k]!) / (d2 * Math.sqrt(d2));
                        }
            for (let k = 0; k < 3; k++)
                images[3 * i + k]! += ((4 * Math.PI) / (3 * side ** 3)) * total[k]!;
        }
        expect(relativeError(images, exact)).toBeLessThan(0.01);
    });
});
