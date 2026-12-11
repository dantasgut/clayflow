// O casco convexo de um conjunto de pontos (spec 046, R2), calculado na criação do colisor, em 64 bits: os vértices do
// casco, as faces (o plano e o contorno, em volta no sentido anti-horário vista de fora; triângulos coplanares
// vizinhos viram uma face só) e as arestas (cada uma com as duas faces que a formam). É o que a fase estreita usa: a
// distância e o suporte para as partículas e o GJK, as faces e as arestas para os eixos separadores.

type Vec3 = readonly [number, number, number];

/** Uma face do casco: o plano `dot(n, p) = offset` (n para fora) e o contorno (índices de vértices). */
export interface HullFace {
    readonly normal: Vec3;
    readonly offset: number;
    readonly loop: readonly number[];
}

/** Uma aresta do casco: os dois vértices e as duas faces que se encontram nela. */
export interface HullEdge {
    readonly a: number;
    readonly b: number;
    readonly faceA: number;
    readonly faceB: number;
}

/** O casco convexo: vértices, faces e arestas. */
export interface ConvexHull {
    readonly vertices: readonly Vec3[];
    readonly faces: readonly HullFace[];
    readonly edges: readonly HullEdge[];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

/** Um triângulo do casco em construção: os vértices (em volta, vista de fora) e o plano. */
interface Triangle {
    readonly v: readonly [number, number, number];
    readonly normal: Vec3;
    readonly offset: number;
}

function triangle(points: readonly Vec3[], a: number, b: number, c: number): Triangle {
    const n = cross(sub(points[b]!, points[a]!), sub(points[c]!, points[a]!));
    const l = length(n);
    const normal: Vec3 = [n[0] / l, n[1] / l, n[2] / l];
    return { v: [a, b, c], normal, offset: dot(normal, points[a]!) };
}

/**
 * O casco convexo dos pontos `flat` (x, y, z seguidos).
 * @throws RangeError com menos de quatro pontos, com coordenada não finita ou com os pontos todos num plano (não há
 *   volume: o casco de um conjunto plano não é uma forma de colisão).
 */
export function convexHull(flat: readonly number[]): ConvexHull {
    if (flat.length % 3 !== 0 || flat.length < 12)
        throw new RangeError(
            `convexHull: ${flat.length / 3} pontos; o casco precisa de pelo menos quatro.`,
        );
    if (flat.some((x) => !Number.isFinite(x)))
        throw new RangeError('convexHull: coordenada não finita.');
    const points: Vec3[] = [];
    for (let i = 0; i < flat.length; i += 3) points.push([flat[i]!, flat[i + 1]!, flat[i + 2]!]);
    const lo = [0, 1, 2].map((a) => Math.min(...points.map((p) => p[a]!)));
    const hi = [0, 1, 2].map((a) => Math.max(...points.map((p) => p[a]!)));
    const size = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
    const eps = 1e-9 * Math.max(size, 1e-30);
    const flatSet = (): never => {
        throw new RangeError('convexHull: os pontos estão todos num plano (sem volume).');
    };

    // O tetraedro de partida: os dois pontos mais afastados num eixo, o mais longe da reta deles, o mais longe do plano.
    const farthest = (score: (p: Vec3) => number): number => {
        let best = 0;
        for (let i = 1; i < points.length; i++)
            if (score(points[i]!) > score(points[best]!)) best = i;
        return best;
    };
    const i0 = farthest((p) => -p[0]);
    const i1 = farthest((p) => length(sub(p, points[i0]!)));
    if (length(sub(points[i1]!, points[i0]!)) <= eps) flatSet();
    const axis = sub(points[i1]!, points[i0]!);
    const i2 = farthest((p) => length(cross(axis, sub(p, points[i0]!))));
    const base = cross(axis, sub(points[i2]!, points[i0]!));
    if (length(base) <= eps * length(axis)) flatSet();
    const baseUnit: Vec3 = [base[0] / length(base), base[1] / length(base), base[2] / length(base)];
    const i3 = farthest((p) => Math.abs(dot(baseUnit, sub(p, points[i0]!))));
    const height = dot(baseUnit, sub(points[i3]!, points[i0]!));
    if (Math.abs(height) <= 1e-7 * size) flatSet();

    // As faces viradas para fora: o quarto ponto fica atrás da base.
    let faces: Triangle[] =
        height < 0
            ? [
                  triangle(points, i0, i1, i2),
                  triangle(points, i0, i3, i1),
                  triangle(points, i1, i3, i2),
                  triangle(points, i2, i3, i0),
              ]
            : [
                  triangle(points, i0, i2, i1),
                  triangle(points, i0, i1, i3),
                  triangle(points, i1, i2, i3),
                  triangle(points, i2, i0, i3),
              ];
    const used = new Set([i0, i1, i2, i3]);
    for (let i = 0; i < points.length; i++) {
        if (used.has(i)) continue;
        const p = points[i]!;
        const visible = faces.filter((f) => dot(f.normal, p) - f.offset > eps);
        if (visible.length === 0) continue;
        // O horizonte: as arestas das faces vistas cuja vizinha não é vista.
        const seen = new Set<string>();
        for (const f of visible)
            for (let k = 0; k < 3; k++) seen.add(`${f.v[k]!},${f.v[(k + 1) % 3]!}`);
        const horizon: [number, number][] = [];
        for (const f of visible)
            for (let k = 0; k < 3; k++) {
                const a = f.v[k]!;
                const b = f.v[(k + 1) % 3]!;
                if (!seen.has(`${b},${a}`)) horizon.push([a, b]);
            }
        const gone = new Set(visible);
        faces = faces.filter((f) => !gone.has(f));
        for (const [a, b] of horizon) faces.push(triangle(points, a, b, i));
    }
    return polygons(points, faces, 1e-7 * size);
}

/** Junta os triângulos coplanares vizinhos em faces, renumera os vértices usados e lista as arestas. */
function polygons(
    points: readonly Vec3[],
    triangles: readonly Triangle[],
    tolerance: number,
): ConvexHull {
    // Os grupos de triângulos no mesmo plano (união pelos vizinhos de aresta).
    const group = triangles.map((_, i) => i);
    const find = (i: number): number => {
        while (group[i] !== i) {
            group[i] = group[group[i]!]!;
            i = group[i]!;
        }
        return i;
    };
    const owner = new Map<string, number>();
    triangles.forEach((t, i) => {
        for (let k = 0; k < 3; k++) owner.set(`${t.v[k]!},${t.v[(k + 1) % 3]!}`, i);
    });
    triangles.forEach((t, i) => {
        for (let k = 0; k < 3; k++) {
            const j = owner.get(`${t.v[(k + 1) % 3]!},${t.v[k]!}`);
            if (j === undefined) continue;
            const other = triangles[j]!;
            const coplanar =
                dot(t.normal, other.normal) > 1 - 1e-10
                && other.v.every(
                    (v) => Math.abs(dot(t.normal, points[v]!) - t.offset) <= tolerance,
                );
            if (coplanar) group[find(i)] = find(j);
        }
    });
    const members = new Map<number, number[]>();
    triangles.forEach((_, i) => {
        const g = find(i);
        members.set(g, [...(members.get(g) ?? []), i]);
    });

    // O contorno de cada grupo: as arestas cuja vizinha é de outro grupo, encadeadas.
    const loops: { loop: number[]; normal: Vec3; offset: number }[] = [];
    for (const list of members.values()) {
        const next = new Map<number, number>();
        for (const i of list) {
            const t = triangles[i]!;
            for (let k = 0; k < 3; k++) {
                const a = t.v[k]!;
                const b = t.v[(k + 1) % 3]!;
                const j = owner.get(`${b},${a}`);
                if (j === undefined || find(j) !== find(i)) next.set(a, b);
            }
        }
        const start = next.keys().next().value!;
        const loop: number[] = [];
        let at = start;
        do {
            loop.push(at);
            at = next.get(at)!;
        } while (at !== start && loop.length <= next.size);
        // Os vértices no meio de um lado reto não são cantos da face.
        const first = triangles[list[0]!]!;
        const corners = loop.filter((v, k) => {
            const before = points[loop[(k + loop.length - 1) % loop.length]!]!;
            const after = points[loop[(k + 1) % loop.length]!]!;
            const turn = cross(sub(points[v]!, before), sub(after, points[v]!));
            return (
                dot(turn, first.normal) > 1e-12 * Math.max(length(sub(after, before)) ** 2, 1e-300)
            );
        });
        loops.push({ loop: corners, normal: first.normal, offset: first.offset });
    }

    // Só os vértices que são canto de alguma face, renumerados.
    const index = new Map<number, number>();
    const vertices: Vec3[] = [];
    for (const f of loops)
        for (const v of f.loop)
            if (!index.has(v)) {
                index.set(v, vertices.length);
                vertices.push(points[v]!);
            }
    const faces: HullFace[] = loops.map((f) => ({
        normal: f.normal,
        offset: f.offset,
        loop: f.loop.map((v) => index.get(v)!),
    }));
    const edgeFace = new Map<string, number>();
    faces.forEach((f, i) => {
        f.loop.forEach((a, k) => edgeFace.set(`${a},${f.loop[(k + 1) % f.loop.length]!}`, i));
    });
    const edges: HullEdge[] = [];
    for (const [key, faceA] of edgeFace) {
        const [a, b] = key.split(',').map(Number) as [number, number];
        if (a > b) continue;
        const faceB = edgeFace.get(`${b},${a}`);
        if (faceB !== undefined) edges.push({ a, b, faceA, faceB });
    }
    return { vertices, faces, edges };
}
