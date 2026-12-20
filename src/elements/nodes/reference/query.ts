// Referência da CPU das consultas de um grafo de geometria a outra malha (spec 049, US6, T053): o ponto da malha mais
// perto de um ponto e o primeiro acerto de um raio, em f64, por força bruta sobre os triângulos (a GPU usa a hierarquia
// da estrutura de raios; o resultado é o mesmo a menos do f32). Malha: vértices de 8 `f32` (posição, normal, uv) e
// triângulos de três índices.
type V = readonly [number, number, number];

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];

/** O resultado de `closestOnMesh`. */
export interface ClosestResult {
    readonly found: boolean;
    readonly distance: number;
    readonly position: V;
    /** A normal da face, virada para o ponto. */
    readonly normal: V;
    readonly triangle: number;
}

/** O ponto do triângulo `(a, b, c)` mais perto de `p` (Ericson, 5.1.5). */
export function closestOnTriangle(p: V, a: V, b: V, c: V): V {
    const ab = sub(b, a);
    const ac = sub(c, a);
    const ap = sub(p, a);
    const d1 = dot(ab, ap);
    const d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return a;
    const bp = sub(p, b);
    const d3 = dot(ab, bp);
    const d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return b;
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, mul(ab, d1 / (d1 - d3)));
    const cp = sub(p, c);
    const d5 = dot(ab, cp);
    const d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return c;
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, mul(ac, d2 / (d2 - d6)));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
        return add(b, mul(sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
    const denom = 1 / (va + vb + vc);
    return add(a, add(mul(ab, vb * denom), mul(ac, vc * denom)));
}

const corner = (vertices: ArrayLike<number>, i: number): V => [
    vertices[i * 8]!,
    vertices[i * 8 + 1]!,
    vertices[i * 8 + 2]!,
];

/** O ponto da malha mais perto de `p`, a menos de `reach`. */
export function closestOnMesh(
    vertices: ArrayLike<number>,
    triangles: ArrayLike<number>,
    p: V,
    reach = Infinity,
): ClosestResult {
    let best: ClosestResult = {
        found: false,
        distance: reach,
        position: p,
        normal: [0, 1, 0],
        triangle: -1,
    };
    for (let t = 0; t < triangles.length / 3; t++) {
        const a = corner(vertices, triangles[t * 3]!);
        const b = corner(vertices, triangles[t * 3 + 1]!);
        const c = corner(vertices, triangles[t * 3 + 2]!);
        const q = closestOnTriangle(p, a, b, c);
        const d = Math.hypot(...sub(q, p));
        if (d >= best.distance) continue;
        const n = cross(sub(b, a), sub(c, a));
        const len = Math.hypot(...n) || 1;
        const side = dot(n, sub(p, q)) >= 0 ? 1 : -1;
        best = {
            found: true,
            distance: d,
            position: q,
            normal: mul(n, side / len),
            triangle: t,
        };
    }
    return best;
}

/** O resultado de `raycastMesh`. */
export interface RayResult {
    readonly hit: boolean;
    readonly distance: number;
    readonly position: V;
    readonly triangle: number;
}

/** O primeiro acerto do raio `origin + t · direction` (Möller–Trumbore, dos dois lados) até `reach`. */
export function raycastMesh(
    vertices: ArrayLike<number>,
    triangles: ArrayLike<number>,
    origin: V,
    direction: V,
    reach = Infinity,
): RayResult {
    let best: RayResult = {
        hit: false,
        distance: reach,
        position: add(origin, mul(direction, reach)),
        triangle: -1,
    };
    for (let t = 0; t < triangles.length / 3; t++) {
        const a = corner(vertices, triangles[t * 3]!);
        const b = corner(vertices, triangles[t * 3 + 1]!);
        const c = corner(vertices, triangles[t * 3 + 2]!);
        const e1 = sub(b, a);
        const e2 = sub(c, a);
        const h = cross(direction, e2);
        const det = dot(e1, h);
        if (Math.abs(det) < 1e-18) continue;
        const f = 1 / det;
        const s = sub(origin, a);
        const u = f * dot(s, h);
        if (u < 0 || u > 1) continue;
        const q = cross(s, e1);
        const v = f * dot(direction, q);
        if (v < 0 || u + v > 1) continue;
        const d = f * dot(e2, q);
        if (d > 0 && d < best.distance)
            best = {
                hit: true,
                distance: d,
                position: add(origin, mul(direction, d)),
                triangle: t,
            };
    }
    return best;
}
