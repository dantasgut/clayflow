// Referência em CPU do depósito das partículas na grade de um volume (spec 047, T049; `particle_deposit.wgsl` e
// `particle_deposit_resolve.wgsl`), na mesma representação: os pesos trilineares em f32, cada parcela em ponto fixo
// (`fixed_from_f32`, arredondamento ao par), as somas em inteiros e a grade pelas somas. Usada pelo teste de unidade e
// pelo smoke `particleVolume`.
import { fixedFromF32, fixedToF32 } from '../../../__smokes__/support/fixedPointReference';

/** O ponto fixo das somas e a unidade da temperatura (`PD_SCALE`, `PD_KELVIN_UNIT`). */
export const DEPOSIT_SCALE = 16384;
export const DEPOSIT_KELVIN_UNIT = 8192;
/** Somas por nó: o peso, o peso × temperatura e o peso × cor. */
const SUMS = 5;

const f32 = Math.fround;

/** Uma partícula do depósito: a posição a partir do centro do volume, a temperatura (K) e a cor. */
export interface DepositParticle {
    readonly position: readonly [number, number, number];
    readonly kelvin?: number;
    readonly color?: readonly [number, number, number];
}

/** O volume: as meias-medidas da caixa e os nós da grade por eixo. */
export interface DepositGrid {
    readonly extent: readonly [number, number, number];
    readonly size: readonly [number, number, number];
}

/** As somas em ponto fixo (cinco inteiros por nó) das partículas dentro da caixa. */
export function depositSums(grid: DepositGrid, particles: readonly DepositParticle[]): Int32Array {
    const [nx, ny, nz] = grid.size;
    const sums = new Int32Array(nx * ny * nz * SUMS);
    for (const p of particles) {
        const u = [0, 1, 2].map((k) =>
            f32(f32(f32(p.position[k]!) / f32(2 * grid.extent[k]!) + 0.5) * (grid.size[k]! - 1)),
        );
        if (u.some((v, k) => v < 0 || v > grid.size[k]! - 1)) continue;
        const cell = u.map((v, k) => Math.min(Math.floor(v), grid.size[k]! - 2));
        const f = u.map((v, k) => f32(v - cell[k]!));
        const kelvin = Math.min(Math.max(f32((p.kelvin ?? 0) / DEPOSIT_KELVIN_UNIT), 0), 1);
        const color = (p.color ?? [1, 1, 1]).map((c) => Math.min(Math.max(f32(c), 0), 1));
        for (let k = 0; k < 8; k++) {
            const o = [k & 1, (k >> 1) & 1, k >> 2];
            const t = o.map((bit, a) => (bit === 1 ? f[a]! : f32(1 - f[a]!)));
            const w = f32(f32(t[0]! * t[1]!) * t[2]!);
            const at =
                (cell[0]! + o[0]! + nx * (cell[1]! + o[1]! + ny * (cell[2]! + o[2]!))) * SUMS;
            sums[at]! += fixedFromF32(w, DEPOSIT_SCALE);
            sums[at + 1]! += fixedFromF32(f32(w * kelvin), DEPOSIT_SCALE);
            for (let c = 0; c < 3; c++)
                sums[at + 2 + c]! += fixedFromF32(f32(w * color[c]!), DEPOSIT_SCALE);
        }
    }
    return sums;
}

/**
 * A grade pelas somas: por nó, a densidade relativa (o peso × `amount` ÷ o volume do nó, o das faces pela metade), a
 * temperatura e a cor médias (0 K e branco no nó vazio) — cinco valores por nó.
 */
export function depositResolve(grid: DepositGrid, sums: Int32Array, amount: number): Float32Array {
    const [nx, ny, nz] = grid.size;
    const out = new Float32Array(nx * ny * nz * SUMS);
    const step = [0, 1, 2].map((k) => f32(f32(2 * grid.extent[k]!) / (grid.size[k]! - 1)));
    for (let node = 0; node < nx * ny * nz; node++) {
        const c = [node % nx, Math.floor(node / nx) % ny, Math.floor(node / (nx * ny))];
        const part = c.map((v, k) => (v === 0 || v === grid.size[k]! - 1 ? 0.5 : 1));
        const volume = f32(
            f32(f32(f32(f32(step[0]! * step[1]!) * step[2]!) * part[0]!) * part[1]!) * part[2]!,
        );
        const at = node * SUMS;
        const weight = fixedToF32(sums[at]!, DEPOSIT_SCALE);
        out[at] = f32(f32(weight * f32(amount)) / volume);
        const filled = weight > 0;
        out[at + 1] = filled
            ? f32(f32(fixedToF32(sums[at + 1]!, DEPOSIT_SCALE) / weight) * DEPOSIT_KELVIN_UNIT)
            : 0;
        for (let k = 0; k < 3; k++)
            out[at + 2 + k] = filled
                ? f32(fixedToF32(sums[at + 2 + k]!, DEPOSIT_SCALE) / weight)
                : 1;
    }
    return out;
}

/** A integral da densidade da grade sobre a caixa (a soma de densidade × volume do nó). */
export function depositMass(grid: DepositGrid, values: ArrayLike<number>, words: number): number {
    const [nx, ny, nz] = grid.size;
    const step = [0, 1, 2].map((k) => (2 * grid.extent[k]!) / (grid.size[k]! - 1));
    let mass = 0;
    for (let node = 0; node < nx * ny * nz; node++) {
        const c = [node % nx, Math.floor(node / nx) % ny, Math.floor(node / (nx * ny))];
        const part = c.reduce((a, v, k) => a * (v === 0 || v === grid.size[k]! - 1 ? 0.5 : 1), 1);
        mass += values[node * words]! * step[0]! * step[1]! * step[2]! * part;
    }
    return mass;
}
