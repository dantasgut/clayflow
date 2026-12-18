// Referência em CPU, em 64 bits, das partículas que interagem aos pares (spec 047, T084; os programas `pair_*.wgsl`), na
// mesma representação: as interações prontas pela linha do par (Lennard-Jones deslocada para zero no corte, a força
// elétrica de curto alcance), a imagem mais próxima nos limites periódicos e o passo de Verlet de velocidade (com o
// termostato de Langevin no meio: BAOAB). Usada pelos testes de unidade e pelo smoke `molecules` (a distribuição de
// distâncias de um líquido de Lennard-Jones).

/** Os parâmetros de um par de espécies (os da `PairInteraction`). */
export interface PairReferenceEntry {
    readonly lennardJones?: {
        readonly epsilon: number;
        readonly sigma: number;
        readonly cutoff: number;
    };
    readonly coulomb?: { readonly constant: number; readonly cutoff: number };
}

/** A força em `a` (o vetor `r` vai de `b` até `a`) e a energia do par. */
export function pairReferenceForce(
    entry: PairReferenceEntry,
    chargeA: number,
    chargeB: number,
    r: readonly number[],
): { force: [number, number, number]; energy: number } {
    const d2 = r[0]! * r[0]! + r[1]! * r[1]! + r[2]! * r[2]!;
    let scale = 0;
    let energy = 0;
    const lj = entry.lennardJones;
    if (lj !== undefined && d2 < lj.cutoff * lj.cutoff) {
        const s6 = ((lj.sigma * lj.sigma) / d2) ** 3;
        const c6 = (lj.sigma / lj.cutoff) ** 6;
        scale += (24 * lj.epsilon * s6 * (2 * s6 - 1)) / d2;
        energy += 4 * lj.epsilon * s6 * (s6 - 1) - 4 * lj.epsilon * c6 * (c6 - 1);
    }
    const el = entry.coulomb;
    if (el !== undefined && d2 < el.cutoff * el.cutoff) {
        const d = Math.sqrt(d2);
        const qq = el.constant * chargeA * chargeB;
        scale += qq / (d2 * d);
        energy += qq * (1 / d - 1 / el.cutoff);
    }
    return { force: [scale * r[0]!, scale * r[1]!, scale * r[2]!], energy };
}

/** Um sistema de uma espécie numa caixa cúbica periódica de lado `side`. */
export interface PairReferenceSystem {
    readonly side: number;
    readonly mass: number;
    readonly entry: PairReferenceEntry;
    readonly positions: Float64Array;
    readonly velocities: Float64Array;
    readonly forces: Float64Array;
    /** A energia potencial dos pares (atualizada com as forças). */
    potential: number;
}

/** A diferença pela imagem mais próxima numa caixa periódica de lado `side`. */
export function minImage(d: number, side: number): number {
    return d - side * Math.round(d / side);
}

/** As forças e a energia potencial do sistema (todos os pares, pela imagem mais próxima). */
export function pairReferenceForces(system: PairReferenceSystem): void {
    const n = system.positions.length / 3;
    const p = system.positions;
    const f = system.forces.fill(0);
    let potential = 0;
    const r = [0, 0, 0];
    for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
            for (let k = 0; k < 3; k++) r[k] = minImage(p[3 * i + k]! - p[3 * j + k]!, system.side);
            const pair = pairReferenceForce(system.entry, 0, 0, r);
            potential += pair.energy;
            for (let k = 0; k < 3; k++) {
                f[3 * i + k]! += pair.force[k]!;
                f[3 * j + k]! -= pair.force[k]!;
            }
        }
    system.potential = potential;
}

/** A energia cinética do sistema. */
export function pairReferenceKinetic(system: PairReferenceSystem): number {
    let sum = 0;
    for (const v of system.velocities) sum += v * v;
    return 0.5 * system.mass * sum;
}

/**
 * Um passo de Verlet de velocidade de tamanho `dt` (as forças do começo já calculadas); com `thermostat`, o atrito e o
 * sorteio de Langevin no meio (`gaussian`: uma gaussiana de média 0 e variância 1 por chamada).
 */
export function pairReferenceStep(
    system: PairReferenceSystem,
    dt: number,
    thermostat?: {
        readonly friction: number;
        readonly energy: number;
        readonly gaussian: () => number;
    },
): void {
    const n = system.positions.length;
    const { positions: p, velocities: v, forces: f, mass, side } = system;
    const c = thermostat === undefined ? 1 : Math.exp(-thermostat.friction * dt);
    const kick = thermostat === undefined ? 0 : Math.sqrt(((1 - c * c) * thermostat.energy) / mass);
    for (let k = 0; k < n; k++) {
        v[k]! += (0.5 * dt * f[k]!) / mass;
        let x = p[k]! + 0.5 * dt * v[k]!;
        if (thermostat !== undefined) v[k] = c * v[k]! + kick * thermostat.gaussian();
        x += 0.5 * dt * v[k]!;
        p[k] = x - side * Math.floor(x / side);
    }
    pairReferenceForces(system);
    for (let k = 0; k < n; k++) v[k]! += (0.5 * dt * f[k]!) / mass;
}

/**
 * A distribuição radial de distâncias g(r) de `positions` numa caixa cúbica periódica de lado `side`: `bins` faixas
 * até `reach` (≤ metade do lado), cada uma a contagem de pares sobre a de um gás ideal da mesma densidade.
 */
export function radialDistribution(
    positions: ArrayLike<number>,
    side: number,
    reach: number,
    bins: number,
): Float64Array {
    const n = positions.length / 3;
    const counts = new Float64Array(bins);
    for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
            let d2 = 0;
            for (let k = 0; k < 3; k++)
                d2 += minImage(positions[3 * i + k]! - positions[3 * j + k]!, side) ** 2;
            const bin = Math.floor((Math.sqrt(d2) / reach) * bins);
            if (bin < bins) counts[bin]! += 2;
        }
    const density = n / side ** 3;
    const width = reach / bins;
    return counts.map((count, b) => {
        const shell = ((4 * Math.PI) / 3) * (((b + 1) * width) ** 3 - (b * width) ** 3);
        return count / (n * density * shell);
    });
}

/** Um gerador de gaussianas de média 0 e variância 1 com semente (Box–Muller sobre o mulberry32). */
export function seededGaussian(seed: number): () => number {
    let state = seed >>> 0;
    const uniform = (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

/**
 * Um líquido de uma espécie numa rede cúbica simples de `perSide`³ partículas na densidade `density`, com velocidades
 * gaussianas na temperatura `temperature` (a energia k_B·T) e o momento total tirado.
 */
export function pairReferenceLattice(
    perSide: number,
    density: number,
    temperature: number,
    entry: PairReferenceEntry,
    seed: number,
): PairReferenceSystem {
    const n = perSide ** 3;
    const side = Math.cbrt(n / density);
    const positions = new Float64Array(3 * n);
    const velocities = new Float64Array(3 * n);
    const gaussian = seededGaussian(seed);
    const mean = [0, 0, 0];
    for (let i = 0; i < n; i++) {
        const cell = [i % perSide, Math.floor(i / perSide) % perSide, Math.floor(i / perSide ** 2)];
        for (let k = 0; k < 3; k++) {
            positions[3 * i + k] = ((cell[k]! + 0.5) * side) / perSide;
            velocities[3 * i + k] = Math.sqrt(temperature) * gaussian();
            mean[k]! += velocities[3 * i + k]! / n;
        }
    }
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) velocities[3 * i + k]! -= mean[k]!;
    const system: PairReferenceSystem = {
        side,
        mass: 1,
        entry,
        positions,
        velocities,
        forces: new Float64Array(3 * n),
        potential: 0,
    };
    pairReferenceForces(system);
    return system;
}
