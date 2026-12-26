// Referência em CPU do passo de um volume de gás (spec 047, T064; os programas de `wgsl/gas/`), na mesma
// representação: a grade esparsa em blocos de 8³ voxels (os blocos com conteúdo da fatia anterior e os 26 em volta), a
// velocidade nas faces (a grade escalonada), a fumaça e o calor no centro, as somas em ponto fixo do depósito e do
// transporte conservativo, as iterações da pressão em duas cores na mesma ordem. Sem colisores (todas as células da
// caixa são livres). Usada pelo teste de unidade e pelo smoke `smoke` (a GPU contra ela, voxel a voxel).

const SIDE = 8;
const VOXELS = 512;
/** Palavras por voxel: a velocidade nas três faces, a densidade, o calor e a pressão. */
export const GAS_REFERENCE_WORDS = 6;
const WORDS = GAS_REFERENCE_WORDS;
const DENSITY = 3;
const HEAT = 4;
const PRESSURE = 5;
/** As marcas de um bloco: tem conteúdo; acabou de entrar pelo depósito. */
const CONTENT = 1;
const FRESH = 2;
/** O ponto fixo das fontes e dos pesos (`GAS_SOURCE_DENSITY`, `GAS_SOURCE_HEAT`, `GAS_WEIGHT_ONE`). */
const SOURCE_DENSITY = 65536;
const SOURCE_HEAT = 256;
const WEIGHT_ONE = 65536;

type Vec3 = [number, number, number];

/** Os parâmetros do volume (os do uniform `gas` e o tempo do passo). */
export interface GasReferenceParams {
    /** Voxels por eixo. */
    readonly size: readonly [number, number, number];
    /** Lado do voxel (m). */
    readonly voxel: number;
    /** O tempo do passo (s). */
    readonly dt: number;
    /** A aceleração por unidade de calor (a direção de cima × o empuxo). */
    readonly lift: readonly [number, number, number];
    /** A aceleração por unidade de densidade (para baixo × o peso). */
    readonly fall: readonly [number, number, number];
    readonly vorticity: number;
    readonly dissipation: number;
    readonly cooling: number;
    readonly thresholdDensity: number;
    readonly thresholdHeat: number;
    readonly iterations: number;
    readonly relaxation: number;
}

/** Um bloco: as coordenadas, as marcas, o estado (512 voxels × 6 palavras) e as fontes (as somas inteiras). */
export interface GasReferenceBrick {
    readonly coords: Vec3;
    flags: number;
    readonly cells: Float32Array;
    readonly sources: Float64Array;
}

/** O estado de um volume: os blocos pela chave das coordenadas e as medidas do último passo. */
export interface GasReferenceState {
    readonly bricks: Map<number, GasReferenceBrick>;
    /** A soma da densidade dos voxels, a maior divergência que sobrou e a maior velocidade. */
    readonly stats: { mass: number; residual: number; speed: number };
}

/** A chave de um bloco (as três coordenadas em 10 bits cada, módulo 1024, como `brick_key`). */
export function gasBrickKey(b: readonly number[]): number {
    return (
        ((b[0]! + 512) & 1023) | (((b[1]! + 512) & 1023) << 10) | (((b[2]! + 512) & 1023) << 20)
    );
}

/** O índice do voxel (0..7 por eixo) num bloco (x mais rápido). */
const voxelIndex = (v: readonly number[]): number => v[0]! + SIDE * (v[1]! + SIDE * v[2]!);

/** Um volume vazio. */
export function gasReferenceEmpty(): GasReferenceState {
    return { bricks: new Map(), stats: { mass: 0, residual: 0, speed: 0 } };
}

function newBrick(coords: Vec3, flags: number): GasReferenceBrick {
    return {
        coords,
        flags,
        cells: new Float32Array(VOXELS * WORDS),
        sources: new Float64Array(VOXELS * 2),
    };
}

const inside = (p: GasReferenceParams, cell: readonly number[]): boolean =>
    cell.every((c, k) => c >= 0 && c < p.size[k]!);

/** O bloco é da grade: os que tocam a caixa e, do lado de lá, o seguinte (`gas_brick_inside`). */
const brickInside = (p: GasReferenceParams, b: readonly number[]): boolean =>
    b.every((c, k) => c >= 0 && c * SIDE <= p.size[k]!);

/** A primeira palavra do voxel global `cell` no bloco dele, ou `undefined` sem bloco. */
function locate(
    state: GasReferenceState,
    cell: readonly number[],
): { brick: GasReferenceBrick; at: number } | undefined {
    const brick = state.bricks.get(gasBrickKey(cell.map((c) => c >> 3)));
    if (brick === undefined) return undefined;
    return { brick, at: voxelIndex(cell.map((c) => c & 7)) };
}

/** Os oito cantos da célula da rede que contém `q`: o voxel e o peso trilinear. */
function corners(q: readonly number[]): { cell: Vec3; weight: number }[] {
    const base = q.map(Math.floor);
    const f = q.map((v, k) => v - base[k]!);
    const out: { cell: Vec3; weight: number }[] = [];
    for (let k = 0; k < 8; k++) {
        const o = [k & 1, (k >> 1) & 1, k >> 2];
        const w = o.map((bit, a) => (bit === 1 ? f[a]! : 1 - f[a]!));
        out.push({
            cell: [base[0]! + o[0]!, base[1]! + o[1]!, base[2]! + o[2]!],
            weight: w[0]! * w[1]! * w[2]!,
        });
    }
    return out;
}

/** A palavra `c` interpolada no ponto `q` da rede (zero onde não há bloco). */
function lerp(state: GasReferenceState, q: readonly number[], c: number): number {
    let sum = 0;
    for (const corner of corners(q)) {
        const at = locate(state, corner.cell);
        if (at !== undefined) sum += corner.weight * at.brick.cells[at.at * WORDS + c]!;
    }
    return sum;
}

/** A velocidade no ponto `g` (voxels): cada componente interpolada na face dela. */
function velocity(state: GasReferenceState, g: readonly number[]): Vec3 {
    return [
        lerp(state, [g[0]!, g[1]! - 0.5, g[2]! - 0.5], 0),
        lerp(state, [g[0]! - 0.5, g[1]!, g[2]! - 0.5], 1),
        lerp(state, [g[0]! - 0.5, g[1]! - 0.5, g[2]!], 2),
    ];
}

/** De onde veio (`sign` = 1) ou aonde vai (−1) o que está em `g`: a velocidade no ponto médio (`gas_trace`). */
function trace(
    state: GasReferenceState,
    p: GasReferenceParams,
    g: readonly number[],
    sign: number,
): Vec3 {
    const step = (sign * p.dt) / p.voxel;
    const u = velocity(state, g);
    const mid = velocity(
        state,
        g.map((v, k) => v - 0.5 * step * u[k]!),
    );
    return [g[0]! - step * mid[0]!, g[1]! - step * mid[1]!, g[2]! - step * mid[2]!];
}

/** Arredondamento ao par (o `round` da WGSL). */
function roundEven(x: number): number {
    const r = Math.round(x);
    return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** Uma partícula do depósito: a posição na grade do gás (voxels) e os kelvins acima da temperatura ambiente. */
export interface GasReferenceParticle {
    readonly g: readonly [number, number, number];
    readonly warmth?: number;
}

/**
 * O depósito das partículas (`gas_deposit.wgsl`): os blocos que elas tocam entram no estado (zerados, com a marca de
 * recém-chegados) e cada uma soma nas fontes dos oito voxels em volta a fumaça do passo (`amount` por segundo, vezes o
 * tempo, sobre o volume do voxel) e o calor dela, em ponto fixo.
 */
export function gasReferenceDeposit(
    state: GasReferenceState,
    p: GasReferenceParams,
    particles: readonly GasReferenceParticle[],
    amount: number,
): void {
    const smoke = Math.fround(
        (Math.fround(amount) * Math.fround(p.dt)) / Math.fround(p.voxel) ** 3,
    );
    for (const particle of particles) {
        const g = particle.g;
        if (!g.every((v, k) => v >= 0.5 && v <= p.size[k]! - 0.5)) continue;
        for (const corner of corners(g.map((v) => v - 0.5))) {
            const coords = corner.cell.map((c) => c >> 3) as Vec3;
            const key = gasBrickKey(coords);
            let brick = state.bricks.get(key);
            if (brick === undefined) {
                brick = newBrick(coords, FRESH);
                state.bricks.set(key, brick);
            }
            const part = smoke * corner.weight;
            const at = voxelIndex(corner.cell.map((c) => c & 7)) * 2;
            brick.sources[at]! += Math.floor(part * SOURCE_DENSITY + 0.5);
            brick.sources[at + 1]! += roundEven(part * (particle.warmth ?? 0) * SOURCE_HEAT);
            brick.flags |= CONTENT;
        }
    }
}

/** Um passo do gás (`GasFlow`): a tabela, a advecção com as fontes, as forças, a projeção e as medidas. */
export function gasReferenceStep(
    prev: GasReferenceState,
    p: GasReferenceParams,
): GasReferenceState {
    const next = gasReferenceEmpty();
    // A tabela do passo: os blocos com conteúdo da fatia anterior e os 26 em volta, dentro da grade.
    for (const brick of prev.bricks.values()) {
        if ((brick.flags & CONTENT) === 0) continue;
        for (let k = 0; k < 27; k++) {
            const b: Vec3 = [
                brick.coords[0] + (k % 3) - 1,
                brick.coords[1] + (Math.floor(k / 3) % 3) - 1,
                brick.coords[2] + Math.floor(k / 9) - 1,
            ];
            if (!brickInside(p, b) || next.bricks.has(gasBrickKey(b))) continue;
            next.bricks.set(gasBrickKey(b), newBrick(b, 0));
        }
    }
    const cellsOf = (
        state: GasReferenceState,
    ): { brick: GasReferenceBrick; v: Vec3; cell: Vec3 }[] => {
        const out: { brick: GasReferenceBrick; v: Vec3; cell: Vec3 }[] = [];
        for (const brick of state.bricks.values())
            for (let i = 0; i < VOXELS; i++) {
                const v: Vec3 = [i & 7, (i >> 3) & 7, i >> 6];
                out.push({
                    brick,
                    v,
                    cell: [
                        brick.coords[0] * SIDE + v[0],
                        brick.coords[1] * SIDE + v[1],
                        brick.coords[2] * SIDE + v[2],
                    ],
                });
            }
        return out;
    };
    const cells = cellsOf(next);
    const center = (cell: readonly number[]): Vec3 => [
        cell[0]! + 0.5,
        cell[1]! + 0.5,
        cell[2]! + 0.5,
    ];

    // O transporte conservativo: os pesos que cada voxel de origem deu (ponto fixo).
    const given = new Map<GasReferenceBrick, Float64Array>();
    for (const brick of prev.bricks.values()) given.set(brick, new Float64Array(VOXELS));
    const departures = new Map<Float32Array, { cell: Vec3; weight: number }[][]>();
    for (const { brick, v, cell } of cells) {
        if (!inside(p, cell)) continue;
        const from = corners(trace(prev, p, center(cell), 1).map((x) => x - 0.5));
        let list = departures.get(brick.cells);
        if (list === undefined) departures.set(brick.cells, (list = []));
        list[voxelIndex(v)] = from;
        for (const corner of from) {
            const at = locate(prev, corner.cell);
            if (at !== undefined)
                given.get(at.brick)![at.at]! += Math.floor(corner.weight * WEIGHT_ONE + 0.5);
        }
    }
    // A advecção: a velocidade de cada face, a fumaça e o calor (com as fontes e a dissipação), a pressão.
    for (const { brick, v, cell } of cells) {
        const out = voxelIndex(v) * WORDS;
        for (let c = 0; c < 3; c++) {
            const face = center(cell);
            face[c]! -= 0.5;
            const q = trace(prev, p, face, 1).map((x) => x - 0.5);
            q[c]! += 0.5;
            brick.cells[out + c] = lerp(prev, q, c);
        }
        let smoke = 0;
        let heat = 0;
        for (const corner of departures.get(brick.cells)?.[voxelIndex(v)] ?? []) {
            const at = locate(prev, corner.cell);
            if (at === undefined) continue;
            const share = corner.weight / Math.max(given.get(at.brick)![at.at]! / WEIGHT_ONE, 1);
            smoke += share * at.brick.cells[at.at * WORDS + DENSITY]!;
            heat += share * at.brick.cells[at.at * WORDS + HEAT]!;
        }
        const before = prev.bricks.get(gasBrickKey(brick.coords));
        let pressure = 0;
        if (before !== undefined) {
            const at = voxelIndex(v);
            pressure = before.cells[at * WORDS + PRESSURE]!;
            if (inside(p, cell)) {
                smoke += before.sources[at * 2]! / SOURCE_DENSITY;
                heat += before.sources[at * 2 + 1]! / SOURCE_HEAT;
            }
        }
        brick.cells[out + DENSITY] = smoke * Math.exp(-p.dissipation * p.dt);
        brick.cells[out + HEAT] = heat * Math.exp(-p.cooling * p.dt);
        brick.cells[out + PRESSURE] = pressure;
    }
    // O que sobrou nos voxels de origem que deram menos do que têm: levado para a frente (ponto fixo).
    const brought = new Map<GasReferenceBrick, Float64Array>();
    for (const brick of next.bricks.values()) brought.set(brick, new Float64Array(VOXELS * 2));
    for (const { brick, v, cell } of cellsOf(prev)) {
        const at = voxelIndex(v);
        const share = given.get(brick)![at]! / WEIGHT_ONE;
        if (share >= 1) continue;
        const left = [
            (1 - share) * brick.cells[at * WORDS + DENSITY]!,
            (1 - share) * brick.cells[at * WORDS + HEAT]!,
        ];
        if (left[0] === 0 && left[1] === 0) continue;
        for (const corner of corners(trace(prev, p, center(cell), -1).map((x) => x - 0.5))) {
            if (!inside(p, corner.cell)) continue;
            const to = locate(next, corner.cell);
            if (to === undefined) continue;
            const sums = brought.get(to.brick)!;
            sums[to.at * 2]! += Math.floor(
                Math.max(corner.weight * left[0]!, 0) * SOURCE_DENSITY + 0.5,
            );
            sums[to.at * 2 + 1]! += roundEven(corner.weight * left[1]! * SOURCE_HEAT);
        }
    }
    for (const [brick, sums] of brought)
        for (let i = 0; i < VOXELS; i++) {
            brick.cells[i * WORDS + DENSITY]! += sums[i * 2]! / SOURCE_DENSITY;
            brick.cells[i * WORDS + HEAT]! += sums[i * 2 + 1]! / SOURCE_HEAT;
        }

    // Os vizinhos de um voxel no passo, e as leituras com zero onde não há bloco.
    const word = (cell: readonly number[], c: number): number | undefined => {
        const at = locate(next, cell);
        return at === undefined ? undefined : at.brick.cells[at.at * WORDS + c]!;
    };
    const shifted = (cell: readonly number[], axis: number, by: number): Vec3 => {
        const out: Vec3 = [cell[0]!, cell[1]!, cell[2]!];
        out[axis]! += by;
        return out;
    };
    const face = (cell: readonly number[], c: number): number => word(cell, c) ?? 0;
    const centered = (cell: readonly number[], c: number): number =>
        0.5 * (face(cell, c) + face(shifted(cell, c, 1), c));
    const slope = (cell: readonly number[], c: number, axis: number): number =>
        0.5 * (centered(shifted(cell, axis, 1), c) - centered(shifted(cell, axis, -1), c));
    // A vorticidade no centro de cada voxel e o módulo dela; depois a força do confinamento.
    const work = new Map<GasReferenceBrick, Float64Array>();
    for (const brick of next.bricks.values()) work.set(brick, new Float64Array(VOXELS * 4));
    for (const { brick, v, cell } of cells) {
        const curl = [
            (slope(cell, 2, 1) - slope(cell, 1, 2)) / p.voxel,
            (slope(cell, 0, 2) - slope(cell, 2, 0)) / p.voxel,
            (slope(cell, 1, 0) - slope(cell, 0, 1)) / p.voxel,
        ];
        work.get(brick)!.set([...curl, Math.hypot(...curl)], voxelIndex(v) * 4);
    }
    const worked = (cell: readonly number[], k: number): number | undefined => {
        const at = locate(next, cell);
        return at === undefined ? undefined : work.get(at.brick)![at.at * 4 + k]!;
    };
    const forces = new Map<GasReferenceBrick, Float64Array>();
    for (const brick of next.bricks.values()) forces.set(brick, new Float64Array(VOXELS * 3));
    for (const { brick, v, cell } of cells) {
        const w = work.get(brick)!;
        const at = voxelIndex(v);
        const curl = [w[at * 4]!, w[at * 4 + 1]!, w[at * 4 + 2]!];
        const toward = [0, 1, 2].map(
            (c) => (worked(shifted(cell, c, 1), 3) ?? 0) - (worked(shifted(cell, c, -1), 3) ?? 0),
        );
        const steep = Math.hypot(...toward);
        if (steep <= 1e-6) continue;
        const n = toward.map((t) => t / steep);
        const scale = p.vorticity * p.voxel;
        forces
            .get(brick)!
            .set(
                [
                    scale * (n[1]! * curl[2]! - n[2]! * curl[1]!),
                    scale * (n[2]! * curl[0]! - n[0]! * curl[2]!),
                    scale * (n[0]! * curl[1]! - n[1]! * curl[0]!),
                ],
                at * 3,
            );
    }
    // As forças em cada face: a média dos dois voxels que ela separa (o de trás sem bloco é ar parado e limpo).
    const pushes: { brick: GasReferenceBrick; at: number; value: number }[] = [];
    for (const { brick, v, cell } of cells) {
        const at = voxelIndex(v);
        for (let c = 0; c < 3; c++) {
            const back = locate(next, shifted(cell, c, -1));
            let swirl = forces.get(brick)![at * 3 + c]!;
            let smoke = brick.cells[at * WORDS + DENSITY]!;
            let warmth = brick.cells[at * WORDS + HEAT]!;
            if (back !== undefined) {
                swirl += forces.get(back.brick)![back.at * 3 + c]!;
                smoke += back.brick.cells[back.at * WORDS + DENSITY]!;
                warmth += back.brick.cells[back.at * WORDS + HEAT]!;
            }
            const a = 0.5 * (swirl + p.lift[c]! * warmth + p.fall[c]! * smoke);
            pushes.push({ brick, at: at * WORDS + c, value: p.dt * a });
        }
    }
    for (const push of pushes) push.brick.cells[push.at]! += push.value;

    // A projeção: a divergência, as iterações em duas cores e o gradiente tirado das faces.
    const FLUID = 0;
    const OPEN = 2;
    const mark = (cell: readonly number[]): number | undefined =>
        locate(next, cell) === undefined ? undefined : inside(p, cell) ? FLUID : OPEN;
    const divergenceOf = (cell: readonly number[]): number => {
        let sum = 0;
        for (let c = 0; c < 3; c++) {
            const front = word(shifted(cell, c, 1), c);
            if (front !== undefined) sum += front - face(cell, c);
        }
        return sum;
    };
    const solve = new Map<GasReferenceBrick, Float64Array>();
    for (const brick of next.bricks.values()) solve.set(brick, new Float64Array(VOXELS * 2));
    for (const { brick, v, cell } of cells) {
        if (mark(cell) !== FLUID) continue;
        const at = voxelIndex(v);
        solve.get(brick)!.set([divergenceOf(cell), brick.cells[at * WORDS + PRESSURE]!], at * 2);
    }
    const pressureOf = (cell: readonly number[]): number => {
        const at = locate(next, cell);
        if (at === undefined || mark(cell) !== FLUID) return 0;
        return solve.get(at.brick)![at.at * 2 + 1]!;
    };
    for (let k = 0; k < p.iterations; k++)
        for (let color = 0; color < 2; color++)
            for (const { brick, v, cell } of cells) {
                if (((v[0] + v[1] + v[2]) & 1) !== color || mark(cell) !== FLUID) continue;
                let sum = 0;
                let open = 0;
                for (let c = 0; c < 3; c++) {
                    const front = shifted(cell, c, 1);
                    if (mark(front) === undefined) continue;
                    // Atrás: sem bloco é ar livre (pressão zero); na frente, o bloco existe.
                    open += 2;
                    sum += pressureOf(shifted(cell, c, -1)) + pressureOf(front);
                }
                if (open === 0) continue;
                const s = solve.get(brick)!;
                const at = voxelIndex(v) * 2;
                s[at + 1]! += p.relaxation * ((sum - s[at]!) / open - s[at + 1]!);
            }
    const drops: { brick: GasReferenceBrick; at: number; value: number }[] = [];
    for (const { brick, v, cell } of cells) {
        const at = voxelIndex(v) * WORDS;
        for (let c = 0; c < 3; c++)
            drops.push({
                brick,
                at: at + c,
                value: pressureOf(cell) - pressureOf(shifted(cell, c, -1)),
            });
    }
    for (const drop of drops) drop.brick.cells[drop.at]! -= drop.value;
    for (const { brick, v, cell } of cells)
        brick.cells[voxelIndex(v) * WORDS + PRESSURE] = pressureOf(cell);

    // As marcas de conteúdo e as medidas.
    for (const { brick, v, cell } of cells) {
        const at = voxelIndex(v) * WORDS;
        const density = brick.cells[at + DENSITY]!;
        next.stats.mass += density;
        if (density > p.thresholdDensity || Math.abs(brick.cells[at + HEAT]!) > p.thresholdHeat)
            brick.flags |= CONTENT;
        if (mark(cell) !== FLUID) continue;
        next.stats.residual = Math.max(next.stats.residual, Math.abs(divergenceOf(cell)));
        for (let c = 0; c < 3; c++)
            next.stats.speed = Math.max(next.stats.speed, Math.abs(brick.cells[at + c]!));
    }
    return next;
}
