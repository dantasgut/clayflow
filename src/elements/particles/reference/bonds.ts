// Referência em CPU, em 64 bits, das ligações entre partículas (spec 047, T096; os programas `bond_force.wgsl`,
// `angle_force.wgsl` e `torsion_force.wgsl`), na mesma representação: a distância e o ângulo com potencial harmônico, a
// torção com potencial periódico. Cada função devolve a energia e a força em cada partícula da ligação.

type Vec = readonly [number, number, number];

const sub = (a: Vec, b: Vec): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): [number, number, number] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const scaled = (a: Vec, s: number): [number, number, number] => [a[0] * s, a[1] * s, a[2] * s];

/** A energia e as forças de uma ligação (uma força por partícula, na ordem da ligação). */
export interface BondReferenceResult {
    readonly energy: number;
    readonly forces: readonly [number, number, number][];
}

/** A ligação de distância: E = ½·k·(d − d₀)². */
export function bondReference(
    a: Vec,
    b: Vec,
    rest: number,
    stiffness: number,
): BondReferenceResult {
    const r = sub(a, b);
    const d = Math.sqrt(dot(r, r));
    const pull = (-stiffness * (d - rest)) / d;
    return {
        energy: 0.5 * stiffness * (d - rest) ** 2,
        forces: [scaled(r, pull), scaled(r, -pull)],
    };
}

/** O ângulo em `b` entre `a` e `c` (rad). */
export function angleOf(a: Vec, b: Vec, c: Vec): number {
    const u = sub(a, b);
    const v = sub(c, b);
    return Math.acos(Math.max(-1, Math.min(1, dot(u, v) / Math.sqrt(dot(u, u) * dot(v, v)))));
}

/** A ligação de ângulo (o vértice é `b`): E = ½·k·(θ − θ₀)². */
export function angleReference(
    a: Vec,
    b: Vec,
    c: Vec,
    rest: number,
    stiffness: number,
): BondReferenceResult {
    const u = sub(a, b);
    const v = sub(c, b);
    const lu = Math.sqrt(dot(u, u));
    const lv = Math.sqrt(dot(v, v));
    const cos = Math.max(-1, Math.min(1, dot(u, v) / (lu * lv)));
    const theta = Math.acos(cos);
    // O seno perto de zero (as três em linha): a força fica limitada.
    const sin = Math.max(Math.sqrt(1 - cos * cos), 1e-6);
    const gain = (stiffness * (theta - rest)) / sin;
    const fa: [number, number, number] = [0, 0, 0];
    const fc: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
        fa[k] = (gain * (v[k]! / lv - (cos * u[k]!) / lu)) / lu;
        fc[k] = (gain * (u[k]! / lu - (cos * v[k]!) / lv)) / lv;
    }
    return {
        energy: 0.5 * stiffness * (theta - rest) ** 2,
        forces: [fa, [-fa[0] - fc[0], -fa[1] - fc[1], -fa[2] - fc[2]], fc],
    };
}

/** O ângulo de torção de `a–b–c–d` em torno de `b–c` (rad, de −π a π). */
export function torsionOf(a: Vec, b: Vec, c: Vec, d: Vec): number {
    const b1 = sub(b, a);
    const b2 = sub(c, b);
    const b3 = sub(d, c);
    const n1 = cross(b1, b2);
    const n2 = cross(b2, b3);
    return Math.atan2(Math.sqrt(dot(b2, b2)) * dot(b1, n2), dot(n1, n2));
}

/** A ligação de torção, periódica: E = k·(1 + cos(n·φ − φ₀)). */
export function torsionReference(
    a: Vec,
    b: Vec,
    c: Vec,
    d: Vec,
    phase: number,
    stiffness: number,
    multiplicity: number,
): BondReferenceResult {
    const b1 = sub(b, a);
    const b2 = sub(c, b);
    const b3 = sub(d, c);
    const n1 = cross(b1, b2);
    const n2 = cross(b2, b3);
    const l2 = Math.sqrt(dot(b2, b2));
    const phi = Math.atan2(l2 * dot(b1, n2), dot(n1, n2));
    // dE/dφ; a força é −dE/dφ · ∂φ/∂r. As normais perto de zero (três em linha): a força fica limitada.
    const slope = -stiffness * multiplicity * Math.sin(multiplicity * phi - phase);
    const da = scaled(n1, -l2 / Math.max(dot(n1, n1), 1e-12));
    const dd = scaled(n2, l2 / Math.max(dot(n2, n2), 1e-12));
    const p = dot(b1, b2) / (l2 * l2);
    const q = dot(b3, b2) / (l2 * l2);
    const db: [number, number, number] = [0, 0, 0];
    const dc: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
        db[k] = -(1 + p) * da[k]! + q * dd[k]!;
        dc[k] = -(1 + q) * dd[k]! + p * da[k]!;
    }
    return {
        energy: stiffness * (1 + Math.cos(multiplicity * phi - phase)),
        forces: [scaled(da, -slope), scaled(db, -slope), scaled(dc, -slope), scaled(dd, -slope)],
    };
}

/**
 * As exclusões derivadas das ligações (spec 047, T091): por partícula, as outras a até `reach` ligações de distância
 * dela (1: as ligadas; 2: também as que fecham um ângulo; 3: também as pontas de uma torção), em ordem crescente.
 */
export function exclusionsReference(
    count: number,
    bonds: readonly (readonly [number, number])[],
    reach: number,
): number[][] {
    const linked: number[][] = Array.from({ length: count }, () => []);
    for (const [i, j] of bonds) {
        linked[i]!.push(j);
        linked[j]!.push(i);
    }
    return linked.map((_, start) => {
        const seen = new Set<number>([start]);
        let front = [start];
        for (let step = 0; step < reach; step++) {
            const next: number[] = [];
            for (const i of front)
                for (const j of linked[i]!)
                    if (!seen.has(j)) {
                        seen.add(j);
                        next.push(j);
                    }
            front = next;
        }
        seen.delete(start);
        return [...seen].sort((x, y) => x - y);
    });
}
