// Referência em CPU (64 bits) da geometria das formas de colisão (spec 046, R2 e R6): as mesmas contas de
// `collision_shapes.wgsl`, na mesma representação — a forma no referencial dela (centrada na origem, o eixo em y) e as
// medidas em `dims` (caixa: meias medidas e arredondamento em `w`; esfera: raio; cápsula: meia altura e raio;
// cilindro e cone: meia altura, raio e arredondamento em `w`). Os testes de unidade a conferem por outro caminho (a
// distância pela função de suporte) e os smokes comparam a GPU com ela.

import type { ConvexHull } from '../colliders/convexHull';

export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];

/** O tipo de uma forma de caixa finita. */
export type ShapeKind = 'box' | 'sphere' | 'capsule' | 'cylinder' | 'cone';

/** A distância com sinal de um ponto à forma e a direção unitária para fora. */
export interface ShapeHit {
    readonly dist: number;
    readonly normal: Vec3;
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3, fallback: Vec3): Vec3 => {
    const l = length(a);
    return l > 1e-12 ? scale(a, 1 / l) : fallback;
};

/** Roda `v` pelo quatérnio `q` (x, y, z, w). */
export function rotate(q: Quat, v: Vec3): Vec3 {
    const [x, y, z, w] = q;
    const tx = 2 * (y * v[2] - z * v[1]);
    const ty = 2 * (z * v[0] - x * v[2]);
    const tz = 2 * (x * v[1] - y * v[0]);
    return [
        v[0] + w * tx + (y * tz - z * ty),
        v[1] + w * ty + (z * tx - x * tz),
        v[2] + w * tz + (x * ty - y * tx),
    ];
}

/** Roda `v` pelo inverso do quatérnio unitário `q`. */
export function rotateInverse(q: Quat, v: Vec3): Vec3 {
    return rotate([-q[0], -q[1], -q[2], q[3]], v);
}

function hitBox(p: Vec3, dims: readonly number[]): ShapeHit {
    const half: Vec3 = [dims[0]!, dims[1]!, dims[2]!];
    const q: Vec3 = [Math.abs(p[0]) - half[0], Math.abs(p[1]) - half[1], Math.abs(p[2]) - half[2]];
    const out: Vec3 = [Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0)];
    const d = length(out) + Math.min(Math.max(q[0], q[1], q[2]), 0);
    const sign = (x: number): number => (x > 0 ? 1 : x < 0 ? -1 : 0);
    const outside = (out[0] > 0 ? 1 : 0) + (out[1] > 0 ? 1 : 0) + (out[2] > 0 ? 1 : 0);
    let g: Vec3;
    if (outside > 1) g = [sign(p[0]) * out[0], sign(p[1]) * out[1], sign(p[2]) * out[2]];
    else {
        // A face mais próxima: a de menor folga.
        const pen: Vec3 = [-q[0], -q[1], -q[2]];
        if (pen[0] <= pen[1] && pen[0] <= pen[2]) g = [sign(p[0]), 0, 0];
        else if (pen[1] <= pen[2]) g = [0, sign(p[1]), 0];
        else g = [0, 0, sign(p[2])];
    }
    return { dist: d - (dims[3] ?? 0), normal: unit(g, [0, 1, 0]) };
}

function hitCapped(p: Vec3, h: number, r1: number, r2: number, round: number): ShapeHit {
    const rho = Math.hypot(p[0], p[2]);
    const q = [rho, p[1]] as const;
    const k1 = [r2, h] as const;
    const k2 = [r2 - r1, 2 * h] as const;
    const below = q[1] < 0;
    const cap = [q[0] - Math.min(q[0], below ? r1 : r2), Math.abs(q[1]) - h] as const;
    const t = Math.min(
        Math.max(
            ((k1[0] - q[0]) * k2[0] + (k1[1] - q[1]) * k2[1]) / (k2[0] * k2[0] + k2[1] * k2[1]),
            0,
        ),
        1,
    );
    const side = [q[0] - k1[0] + k2[0] * t, q[1] - k1[1] + k2[1] * t] as const;
    const inside = side[0] < 0 && cap[1] < 0;
    const cap2 = cap[0] * cap[0] + cap[1] * cap[1];
    const side2 = side[0] * side[0] + side[1] * side[1];
    const byCap = cap2 < side2;
    const d = Math.sqrt(Math.min(cap2, side2));
    const away = byCap ? ([cap[0], cap[1] * (below ? -1 : 1)] as const) : side;
    const slant = Math.hypot(2 * h, r1 - r2);
    let n2: readonly [number, number] = byCap
        ? [0, below ? -1 : 1]
        : [(2 * h) / slant, (r1 - r2) / slant];
    if (d > 1e-12) n2 = [(inside ? -away[0] : away[0]) / d, (inside ? -away[1] : away[1]) / d];
    const radial = rho > 1e-12 ? ([p[0] / rho, p[2] / rho] as const) : ([1, 0] as const);
    return {
        dist: (inside ? -d : d) - round,
        normal: [radial[0] * n2[0], n2[1], radial[1] * n2[0]],
    };
}

/** A distância com sinal do ponto `p` (no referencial da forma) à forma e a direção unitária para fora. */
export function shapeDistance(kind: ShapeKind, dims: readonly number[], p: Vec3): ShapeHit {
    if (kind === 'box') return hitBox(p, dims);
    if (kind === 'capsule') {
        const h = dims[0]!;
        const from: Vec3 = [p[0], p[1] - Math.min(Math.max(p[1], -h), h), p[2]];
        return { dist: length(from) - dims[1]!, normal: unit(from, [1, 0, 0]) };
    }
    if (kind === 'cylinder') return hitCapped(p, dims[0]!, dims[1]!, dims[1]!, dims[3] ?? 0);
    if (kind === 'cone') return hitCapped(p, dims[0]!, dims[1]!, 0, dims[3] ?? 0);
    return { dist: length(p) - dims[0]!, normal: unit(p, [0, 1, 0]) };
}

/** O ponto da forma mais distante na direção `dir` (no referencial da forma). */
export function shapeSupport(kind: ShapeKind, dims: readonly number[], dir: Vec3): Vec3 {
    const u = unit(dir, [0, 1, 0]);
    const up = dir[1] >= 0 ? 1 : -1;
    const rho = Math.hypot(dir[0], dir[2]);
    const radial = rho > 1e-12 ? ([dir[0] / rho, dir[2] / rho] as const) : ([1, 0] as const);
    const round = dims[3] ?? 0;
    if (kind === 'box')
        return add(
            [
                (dir[0] >= 0 ? 1 : -1) * dims[0]!,
                (dir[1] >= 0 ? 1 : -1) * dims[1]!,
                (dir[2] >= 0 ? 1 : -1) * dims[2]!,
            ],
            scale(u, round),
        );
    if (kind === 'capsule') return add([0, up * dims[0]!, 0], scale(u, dims[1]!));
    if (kind === 'cylinder')
        return add([radial[0] * dims[1]!, up * dims[0]!, radial[1] * dims[1]!], scale(u, round));
    if (kind === 'cone') {
        const apex = dims[0]! * dir[1];
        const rim = dims[1]! * rho - dims[0]! * dir[1];
        const core: Vec3 =
            apex >= rim
                ? [0, dims[0]!, 0]
                : [radial[0] * dims[1]!, -dims[0]!, radial[1] * dims[1]!];
        return add(core, scale(u, round));
    }
    return scale(u, dims[0]!);
}

/** A meia medida, por eixo, da caixa envolvente da forma rodada por `rotation`. */
export function shapeHalf(kind: ShapeKind, dims: readonly number[], rotation: Quat): Vec3 {
    const round = dims[3] ?? 0;
    if (kind === 'box') {
        const ex = rotate(rotation, [1, 0, 0]);
        const ey = rotate(rotation, [0, 1, 0]);
        const ez = rotate(rotation, [0, 0, 1]);
        const along = (a: 0 | 1 | 2): number =>
            Math.abs(ex[a]) * dims[0]!
            + Math.abs(ey[a]) * dims[1]!
            + Math.abs(ez[a]) * dims[2]!
            + round;
        return [along(0), along(1), along(2)];
    }
    const axis = rotate(rotation, [0, 1, 0]);
    if (kind === 'capsule')
        return [
            Math.abs(axis[0]) * dims[0]! + dims[1]!,
            Math.abs(axis[1]) * dims[0]! + dims[1]!,
            Math.abs(axis[2]) * dims[0]! + dims[1]!,
        ];
    if (kind === 'cylinder' || kind === 'cone') {
        const along = (a: number): number =>
            Math.abs(a) * dims[0]! + dims[1]! * Math.sqrt(Math.max(1 - a * a, 0)) + round;
        return [along(axis[0]), along(axis[1]), along(axis[2])];
    }
    const r = Math.abs(dims[0]!);
    return [r, r, r];
}

/**
 * A distância com sinal de `p` (no referencial do casco) ao casco alargado de `round`, e a direção unitária para fora
 * — a conta de `collision_hull.wgsl`: dentro, a da face mais próxima; fora, a do ponto mais perto do casco (o mais
 * perto entre os das faces que o ponto vê).
 */
export function hullDistance(hull: ConvexHull, round: number, p: Vec3): ShapeHit {
    const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a: Vec3, b: Vec3): Vec3 => [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
    let inside = -Infinity;
    let insideN: Vec3 = [0, 1, 0];
    let outside2 = Infinity;
    let nearest = p;
    for (const face of hull.faces) {
        const d = dot(face.normal, p) - face.offset;
        if (d > inside) {
            inside = d;
            insideN = face.normal;
        }
        if (d <= 0) continue;
        const q = sub(p, scale(face.normal, d));
        let best = q;
        let best2 = Infinity;
        face.loop.forEach((index, k) => {
            const a = hull.vertices[face.loop[(k + face.loop.length - 1) % face.loop.length]!]!;
            const b = hull.vertices[index]!;
            const ab = sub(b, a);
            if (dot(sub(q, a), cross(ab, face.normal)) <= 0) return;
            const t = Math.min(Math.max(dot(sub(q, a), ab) / Math.max(dot(ab, ab), 1e-300), 0), 1);
            const c = add(a, scale(ab, t));
            const d2 = dot(sub(q, c), sub(q, c));
            if (d2 < best2) {
                best2 = d2;
                best = c;
            }
        });
        const d2 = dot(sub(p, best), sub(p, best));
        if (d2 < outside2) {
            outside2 = d2;
            nearest = best;
        }
    }
    if (inside <= 0) return { dist: inside - round, normal: insideN };
    const dist = Math.sqrt(outside2);
    return { dist: dist - round, normal: unit(sub(p, nearest), insideN) };
}

/** O ponto do casco alargado de `round` mais distante na direção `dir`. */
export function hullSupport(hull: ConvexHull, round: number, dir: Vec3): Vec3 {
    let best = hull.vertices[0]!;
    let reach = best[0] * dir[0] + best[1] * dir[1] + best[2] * dir[2];
    for (const v of hull.vertices) {
        const r = v[0] * dir[0] + v[1] * dir[1] + v[2] * dir[2];
        if (r > reach) {
            reach = r;
            best = v;
        }
    }
    return add(best, scale(unit(dir, [0, 1, 0]), round));
}
