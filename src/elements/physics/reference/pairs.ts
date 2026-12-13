// Referência em CPU (64 bits) da fase estreita entre formas (spec 046, R6): os mesmos algoritmos dos programas
// `collision_narrow_*.wgsl`, na mesma representação — cada forma com a pose no mundo, a distância com sinal e a função
// de suporte (`shapes.ts`); os poliedros (caixa, casco) com vértices, faces e arestas. O contato: o ponto na superfície
// de B, a normal de B para A, a profundidade (positiva com penetração) e a feição. Os testes de unidade a conferem por
// outro caminho e o smoke `shapePairs` compara os contatos lidos da GPU com ela.
import type { ConvexHull } from '../colliders/convexHull';
import {
    hullDistance,
    hullSupport,
    rotate,
    rotateInverse,
    shapeDistance,
    shapeSupport,
    type Quat,
    type ShapeHit,
    type ShapeKind,
    type Vec3,
} from './shapes';

/** Uma forma no mundo: o tipo, as medidas, a pose e, no casco, o casco. */
export interface PlacedShape {
    readonly kind: ShapeKind | 'convex';
    readonly dims: readonly number[];
    readonly position: Vec3;
    readonly rotation: Quat;
    readonly hull?: ConvexHull;
}

/** Um contato entre duas formas. */
export interface PairContact {
    /** O ponto, na superfície de B. */
    readonly point: Vec3;
    /** A normal unitária, de B para A. */
    readonly normal: Vec3;
    /** A profundidade: positiva com penetração, negativa com folga. */
    readonly depth: number;
    /** A feição (estável enquanto o contato existe). */
    readonly feature: number;
}

/** A classe do teste de um par (a tabela de classes de `collision_pair.wgsl`). */
export type PairClass = 'point' | 'segment' | 'polyhedra' | 'convex';

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 => {
    const l = length(a);
    return l > 1e-12 ? scale(a, 1 / l) : fallback;
};
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];

/**
 * Arestas de um casco, no máximo, para ele ser testado por eixos separadores: o custo desse teste cresce com o produto
 * das arestas dos dois poliedros, e o do GJK com os vértices (medido: spec 046, R6).
 */
export const SAT_EDGES = 36;

/**
 * A forma é um poliedro de cantos vivos testado por eixos separadores (caixa, ou casco de poucas arestas, sem
 * arredondamento)?
 */
export const isPolyhedron = (s: PlacedShape): boolean =>
    (s.dims[3] ?? 0) === 0
    && (s.kind === 'box' || (s.kind === 'convex' && (s.hull?.edges.length ?? 0) <= SAT_EDGES));

/** A classe do teste do par: pelo tipo e pelo arredondamento das duas formas. */
export function pairClass(a: PlacedShape, b: PlacedShape): PairClass {
    if (a.kind === 'sphere' || b.kind === 'sphere') return 'point';
    if (a.kind === 'capsule' || b.kind === 'capsule') return 'segment';
    if (isPolyhedron(a) && isPolyhedron(b)) return 'polyhedra';
    return 'convex';
}

/** A distância com sinal do ponto `p` do mundo à forma e a direção para fora (no mundo). */
export function worldDistance(s: PlacedShape, p: Vec3): ShapeHit {
    const local = rotateInverse(s.rotation, sub(p, s.position));
    const hit =
        s.kind === 'convex'
            ? hullDistance(s.hull!, s.dims[3] ?? 0, local)
            : shapeDistance(s.kind, s.dims, local);
    return { dist: hit.dist, normal: rotate(s.rotation, hit.normal) };
}

/** O ponto da forma mais distante na direção `dir` do mundo. */
export function worldSupport(s: PlacedShape, dir: Vec3): Vec3 {
    const local = rotateInverse(s.rotation, dir);
    const point =
        s.kind === 'convex'
            ? hullSupport(s.hull!, s.dims[3] ?? 0, local)
            : shapeSupport(s.kind, s.dims, local);
    return add(s.position, rotate(s.rotation, point));
}

// ── Ponto: uma das formas é esfera ───────────────────────────────────────────────────────────────────────────────

/** Esfera contra qualquer forma: a distância da outra no centro da esfera, menos o raio. */
export function pointPair(a: PlacedShape, b: PlacedShape): PairContact[] {
    if (a.kind === 'sphere') {
        const hit = worldDistance(b, a.position);
        const gap = hit.dist - a.dims[0]!;
        // O ponto na superfície de B: do centro da esfera, a distância de B de volta pela normal.
        return [
            {
                point: sub(a.position, scale(hit.normal, hit.dist)),
                normal: hit.normal,
                depth: -gap,
                feature: 0,
            },
        ];
    }
    // B é a esfera: a normal de B para A é a contrária da de A no centro de B.
    const hit = worldDistance(a, b.position);
    const gap = hit.dist - b.dims[0]!;
    return [
        {
            point: sub(b.position, scale(hit.normal, b.dims[0]!)),
            normal: neg(hit.normal),
            depth: -gap,
            feature: 0,
        },
    ];
}

// ── Segmento: uma das formas é cápsula ───────────────────────────────────────────────────────────────────────────

/** Os extremos do eixo de uma cápsula no mundo. */
function capsuleAxis(s: PlacedShape): [Vec3, Vec3] {
    const half = rotate(s.rotation, [0, s.dims[0]!, 0]);
    return [sub(s.position, half), add(s.position, half)];
}

/** Os parâmetros (s, t) dos pontos mais próximos dos segmentos p0p1 e q0q1 (Ericson, 5.1.9). */
export function closestSegments(p0: Vec3, p1: Vec3, q0: Vec3, q1: Vec3): [number, number] {
    const d1 = sub(p1, p0);
    const d2 = sub(q1, q0);
    const r = sub(p0, q0);
    const a = dot(d1, d1);
    const e = dot(d2, d2);
    const f = dot(d2, r);
    const clamp01 = (x: number): number => Math.min(Math.max(x, 0), 1);
    if (a <= 1e-18 && e <= 1e-18) return [0, 0];
    if (a <= 1e-18) return [0, clamp01(f / e)];
    const c = dot(d1, r);
    if (e <= 1e-18) return [clamp01(-c / a), 0];
    const b = dot(d1, d2);
    const denom = a * e - b * b;
    let s = denom > 1e-12 * a * e ? clamp01((b * f - c * e) / denom) : 0;
    let t = (b * s + f) / e;
    if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
    } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
    }
    return [s, t];
}

/** Passos da busca de seção áurea do mínimo da distância ao longo do eixo da cápsula. */
export const SEGMENT_STEPS = 28;

/**
 * Cápsula contra qualquer forma que não seja esfera. Entre duas cápsulas, os pontos mais próximos dos dois eixos (e,
 * com os eixos paralelos, os dois extremos do trecho em que se cobrem). Contra as demais, o mínimo da distância da
 * outra ao longo do eixo e as duas pontas: as pontas a até `slop` do mínimo dão dois contatos (a cápsula deitada).
 */
export function segmentPair(a: PlacedShape, b: PlacedShape, slop: number): PairContact[] {
    if (a.kind !== 'capsule') {
        // B é a cápsula: o mesmo teste com os papéis trocados; a normal e o ponto passam para o lado de B.
        return segmentPair(b, a, slop).map((c) => ({
            point: add(c.point, scale(c.normal, -c.depth)),
            normal: neg(c.normal),
            depth: c.depth,
            feature: c.feature,
        }));
    }
    const [a0, a1] = capsuleAxis(a);
    const ra = a.dims[1]!;
    if (b.kind === 'capsule') {
        const [b0, b1] = capsuleAxis(b);
        const rb = b.dims[1]!;
        const at = (s: number, t: number, feature: number): PairContact => {
            const p = add(a0, scale(sub(a1, a0), s));
            const q = add(b0, scale(sub(b1, b0), t));
            const n = unit(sub(p, q));
            return {
                point: add(q, scale(n, rb)),
                normal: n,
                depth: ra + rb - length(sub(p, q)),
                feature,
            };
        };
        const da = sub(a1, a0);
        const db = sub(b1, b0);
        const parallel = length(cross(da, db)) <= 1e-6 * length(da) * length(db);
        if (parallel && dot(da, da) > 1e-18 && dot(db, db) > 1e-18) {
            // Eixos paralelos: os extremos do trecho de A coberto por B (os de B projetados em A, dentro de A).
            const along = (q: Vec3): number => dot(sub(q, a0), da) / dot(da, da);
            const lo = Math.max(0, Math.min(along(b0), along(b1)));
            const hi = Math.min(1, Math.max(along(b0), along(b1)));
            if (hi - lo > 1e-6) {
                const onB = (s: number): number => {
                    const p = add(a0, scale(da, s));
                    return Math.min(Math.max(dot(sub(p, b0), db) / dot(db, db), 0), 1);
                };
                return [at(lo, onB(lo), 1), at(hi, onB(hi), 2)];
            }
        }
        const [s, t] = closestSegments(a0, a1, b0, b1);
        return [at(s, t, 0)];
    }
    const f = (t: number): ShapeHit => worldDistance(b, add(a0, scale(sub(a1, a0), t)));
    // A distância a um convexo ao longo de uma reta é convexa: a seção áurea acha o mínimo.
    const golden = (Math.sqrt(5) - 1) / 2;
    let lo = 0;
    let hi = 1;
    let x1 = hi - golden * (hi - lo);
    let x2 = lo + golden * (hi - lo);
    let f1 = f(x1).dist;
    let f2 = f(x2).dist;
    for (let k = 0; k < SEGMENT_STEPS; k++) {
        if (f1 <= f2) {
            hi = x2;
            x2 = x1;
            f2 = f1;
            x1 = hi - golden * (hi - lo);
            f1 = f(x1).dist;
        } else {
            lo = x1;
            x1 = x2;
            f1 = f2;
            x2 = lo + golden * (hi - lo);
            f2 = f(x2).dist;
        }
    }
    const best = 0.5 * (lo + hi);
    const at = (t: number, feature: number): PairContact => {
        const p = add(a0, scale(sub(a1, a0), t));
        const hit = f(t);
        return {
            point: sub(p, scale(hit.normal, hit.dist)),
            normal: hit.normal,
            depth: ra - hit.dist,
            feature,
        };
    };
    const least = Math.min(f(best).dist, f(0).dist, f(1).dist);
    const ends = [0, 1].filter((t) => f(t).dist <= least + slop);
    if (ends.length === 2) return [at(0, 1), at(1, 2)];
    if (ends.length === 1 && Math.abs(best - ends[0]!) > 1e-3)
        return [at(best, 0), at(ends[0]!, ends[0] === 0 ? 1 : 2)];
    if (ends.length === 1) return [at(ends[0]!, ends[0] === 0 ? 1 : 2)];
    return [at(best, 0)];
}

// ── Poliedros: eixos separadores e a face recortada ──────────────────────────────────────────────────────────────

/** Um poliedro no mundo: os vértices, as faces (plano e contorno) e as arestas (com as duas faces). */
export interface Polyhedron {
    readonly vertices: readonly Vec3[];
    readonly faces: readonly { normal: Vec3; offset: number; loop: readonly number[] }[];
    readonly edges: readonly { a: number; b: number; faceA: number; faceB: number }[];
    readonly center: Vec3;
}

/** As faces de uma caixa: o eixo, o sinal e os cantos em volta (anti-horário vista de fora); o canto k = bits xyz. */
const BOX_FACES: readonly { axis: 0 | 1 | 2; sign: 1 | -1; loop: readonly number[] }[] = [
    { axis: 0, sign: -1, loop: [0, 4, 6, 2] },
    { axis: 0, sign: 1, loop: [1, 3, 7, 5] },
    { axis: 1, sign: -1, loop: [0, 1, 5, 4] },
    { axis: 1, sign: 1, loop: [2, 6, 7, 3] },
    { axis: 2, sign: -1, loop: [0, 2, 3, 1] },
    { axis: 2, sign: 1, loop: [4, 5, 7, 6] },
];

/** As arestas de uma caixa: os dois cantos e as duas faces (a ordem de `collision_poly.wgsl`). */
const BOX_EDGES: readonly [number, number, number, number][] = [
    [0, 1, 2, 4],
    [2, 3, 4, 3],
    [4, 5, 5, 2],
    [6, 7, 3, 5],
    [0, 2, 4, 0],
    [1, 3, 1, 4],
    [4, 6, 0, 5],
    [5, 7, 5, 1],
    [0, 4, 0, 2],
    [1, 5, 2, 1],
    [2, 6, 3, 0],
    [3, 7, 1, 3],
];

/** O poliedro de uma caixa ou de um casco (sem arredondamento), no mundo. */
export function polyhedronOf(s: PlacedShape): Polyhedron {
    const toWorld = (v: Vec3): Vec3 => add(s.position, rotate(s.rotation, v));
    if (s.kind === 'convex') {
        const hull = s.hull!;
        return {
            vertices: hull.vertices.map(toWorld),
            faces: hull.faces.map((f) => {
                const normal = rotate(s.rotation, f.normal);
                return { normal, offset: f.offset + dot(normal, s.position), loop: f.loop };
            }),
            edges: hull.edges,
            center: s.position,
        };
    }
    const h = s.dims;
    const vertices: Vec3[] = [];
    for (let k = 0; k < 8; k++)
        vertices.push(
            toWorld([
                (k & 1) !== 0 ? h[0]! : -h[0]!,
                (k & 2) !== 0 ? h[1]! : -h[1]!,
                (k & 4) !== 0 ? h[2]! : -h[2]!,
            ]),
        );
    const faces = BOX_FACES.map((f) => {
        const local: [number, number, number] = [0, 0, 0];
        local[f.axis] = f.sign;
        const normal = rotate(s.rotation, local);
        return { normal, offset: dot(normal, s.position) + h[f.axis]!, loop: f.loop };
    });
    return {
        vertices,
        faces,
        edges: BOX_EDGES.map(([a, b, faceA, faceB]) => ({ a, b, faceA, faceB })),
        center: s.position,
    };
}

/** O menor de n·v sobre os vértices do poliedro. */
function lowest(p: Polyhedron, n: Vec3): number {
    let best = Infinity;
    for (const v of p.vertices) best = Math.min(best, dot(n, v));
    return best;
}

/** Folga a favor da face sobre a aresta e da face de A sobre a de B (a feição não troca por arredondamento). */
export const SAT_FACE_BIAS = 1e-4;
/** Com penetração, a fração da profundidade pela qual a aresta tem de vencer a face, e a face de B a de A (Gregorius). */
export const SAT_EDGE_RELATIVE = 0.1;
export const SAT_FACE_RELATIVE = 0.02;
/** Pontos de um contorno recortado, no máximo. */
export const SAT_CLIP_POINTS = 16;
/**
 * Seno do ângulo abaixo do qual duas arestas contam como paralelas e o produto delas não é eixo (Gregorius): a direção
 * dele não é confiável, e a separação entre arestas quase paralelas é a de uma face.
 */
export const SAT_PARALLEL = 5e-3;

/** O resultado dos eixos separadores: a separação (negativa com penetração) e a feição vencedora. */
export interface SatAxis {
    readonly separation: number;
    readonly kind: 'faceA' | 'faceB' | 'edges';
    /** A face de referência, ou as duas arestas. */
    readonly index: number;
    readonly other: number;
    /** A normal do eixo, de A para B. */
    readonly axis: Vec3;
}

/**
 * Os eixos separadores de dois poliedros (Gregorius, GDC 2013): as normais das faces de A e de B (a separação é o ponto
 * de apoio do outro no sentido contrário) e os produtos das arestas que formam face na soma de Minkowski. Devolve o
 * eixo de maior separação, preferindo face a aresta e a face de A à de B.
 */
export function satAxis(a: Polyhedron, b: Polyhedron): SatAxis {
    let bestA = { separation: -Infinity, index: 0 };
    a.faces.forEach((f, i) => {
        const s = lowest(b, f.normal) - f.offset;
        if (s > bestA.separation) bestA = { separation: s, index: i };
    });
    let bestB = { separation: -Infinity, index: 0 };
    b.faces.forEach((f, i) => {
        const s = lowest(a, f.normal) - f.offset;
        if (s > bestB.separation) bestB = { separation: s, index: i };
    });
    let bestE = { separation: -Infinity, index: 0, other: 0, axis: [0, 1, 0] as Vec3 };
    a.edges.forEach((ea, i) => {
        const pa = a.vertices[ea.a]!;
        const da = sub(a.vertices[ea.b]!, pa);
        const an = a.faces[ea.faceA]!.normal;
        const bn = a.faces[ea.faceB]!.normal;
        b.edges.forEach((eb, j) => {
            const pb = b.vertices[eb.a]!;
            const db = sub(b.vertices[eb.b]!, pb);
            // As normais das faces de B entram negadas (a soma de Minkowski de A com −B).
            const cn = neg(b.faces[eb.faceA]!.normal);
            const dn = neg(b.faces[eb.faceB]!.normal);
            // Os arcos (an, bn) e (cn, dn) se cruzam na esfera de Gauss: as arestas formam face na soma.
            const cba = dot(cn, cross(bn, an));
            const dba = dot(dn, cross(bn, an));
            const adc = dot(an, cross(dn, cn));
            const bdc = dot(bn, cross(dn, cn));
            if (!(cba * dba < 0 && adc * bdc < 0 && cba * bdc > 0)) return;
            let axis = cross(da, db);
            const l = length(axis);
            if (l <= SAT_PARALLEL * length(da) * length(db)) return;
            axis = scale(axis, 1 / l);
            // Para fora de A.
            if (dot(axis, sub(pa, a.center)) < 0) axis = neg(axis);
            const s = dot(axis, sub(pb, pa));
            if (s > bestE.separation) bestE = { separation: s, index: i, other: j, axis };
        });
    });
    const face = Math.max(bestA.separation, bestB.separation);
    // Com penetração, a aresta só vence a face por uma fração da profundidade (um eixo de aresta quase igual à normal
    // de uma face daria um ponto só onde a face dá o contorno inteiro); e a face de B, a de A.
    if (bestE.separation > face + SAT_EDGE_RELATIVE * Math.max(-face, 0) + SAT_FACE_BIAS)
        return {
            separation: bestE.separation,
            kind: 'edges',
            index: bestE.index,
            other: bestE.other,
            axis: bestE.axis,
        };
    if (
        bestB.separation
        > bestA.separation + SAT_FACE_RELATIVE * Math.max(-bestA.separation, 0) + SAT_FACE_BIAS
    )
        return {
            separation: bestB.separation,
            kind: 'faceB',
            index: bestB.index,
            other: 0,
            axis: neg(b.faces[bestB.index]!.normal),
        };
    return {
        separation: bestA.separation,
        kind: 'faceA',
        index: bestA.index,
        other: 0,
        axis: a.faces[bestA.index]!.normal,
    };
}

/**
 * Um ponto do contorno que se recorta: a posição, a identidade (estável enquanto o contato existe: um vértice da face
 * incidente, o cruzamento de um lado dela com um lado da de referência, ou um canto da de referência) e o lado que sai
 * dele (um lado da incidente, ou `SAT_SIDE_REFERENCE` mais um lado da de referência).
 */
interface OutlinePoint {
    readonly point: Vec3;
    readonly id: number;
    readonly side: number;
}

const SAT_SIDE_REFERENCE = 64;

/** A identidade do ponto em que o lado `side` do contorno cruza o lado `by` da face de referência. */
function crossingId(side: number, by: number): number {
    if (side >= SAT_SIDE_REFERENCE) return (2 << 12) | ((side & 63) << 6) | by;
    return (1 << 12) | (side << 6) | by;
}

/** Recorta o contorno pelo semiespaço dot(n, p) ≤ offset — o lado `by` da face de referência (Sutherland–Hodgman). */
function clip(points: OutlinePoint[], n: Vec3, offset: number, by: number): OutlinePoint[] {
    const out: OutlinePoint[] = [];
    for (let k = 0; k < points.length; k++) {
        const p = points[k]!;
        const q = points[(k + 1) % points.length]!;
        const dp = dot(n, p.point) - offset;
        const dq = dot(n, q.point) - offset;
        if (dp <= 0) out.push(p);
        if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0))
            out.push({
                point: add(p.point, scale(sub(q.point, p.point), dp / (dp - dq))),
                id: crossingId(p.side, by),
                // Saindo do semiespaço, o contorno segue pelo lado da de referência; entrando, pelo lado em que estava.
                side: dp < 0 ? SAT_SIDE_REFERENCE | by : p.side,
            });
    }
    return out.slice(0, SAT_CLIP_POINTS);
}

/**
 * Reduz um conjunto de pontos de contato a quatro (a ordem de `collision_manifold.wgsl`): o mais fundo; o mais distante
 * dele; o que faz o maior triângulo com os dois; o que mais aumenta a área do outro lado.
 */
export function reduceManifold<T extends { point: Vec3; depth: number }>(
    points: T[],
    n: Vec3,
): T[] {
    if (points.length <= 4) return points;
    const pick = (score: (p: T) => number): T => {
        let best = points[0]!;
        for (const p of points) if (score(p) > score(best)) best = p;
        return best;
    };
    const first = pick((p) => p.depth);
    const second = pick((p) => dot(sub(p.point, first.point), sub(p.point, first.point)));
    const area = (p: T): number =>
        dot(cross(sub(first.point, p.point), sub(second.point, p.point)), n);
    const third = pick((p) => area(p));
    const fourth = pick((p) => -area(p));
    const out: T[] = [];
    for (const p of [first, second, third, fourth]) if (!out.includes(p)) out.push(p);
    return out;
}

/**
 * Dois poliedros (caixa, casco): o eixo de maior separação e, se as formas estão a menos de `margin`, os pontos do
 * contato. Por face: a face incidente (a de normal mais contrária) recortada pelos lados da de referência, os pontos
 * a menos de `margin` do plano dela, reduzidos a quatro. Por aresta contra aresta: o par de pontos mais próximos.
 */
export function polyhedraPair(sa: PlacedShape, sb: PlacedShape, margin: number): PairContact[] {
    const a = polyhedronOf(sa);
    const b = polyhedronOf(sb);
    const axis = satAxis(a, b);
    if (axis.separation > margin) return [];
    if (axis.kind === 'edges') {
        const ea = a.edges[axis.index]!;
        const eb = b.edges[axis.other]!;
        const [s, t] = closestSegments(
            a.vertices[ea.a]!,
            a.vertices[ea.b]!,
            b.vertices[eb.a]!,
            b.vertices[eb.b]!,
        );
        const q = add(b.vertices[eb.a]!, scale(sub(b.vertices[eb.b]!, b.vertices[eb.a]!), t));
        void s;
        return [
            {
                point: q,
                normal: neg(axis.axis),
                depth: -axis.separation,
                feature: ((1 << 31) | (axis.index << 12) | axis.other) >>> 0,
            },
        ];
    }
    const refIsA = axis.kind === 'faceA';
    const ref = refIsA ? a : b;
    const inc = refIsA ? b : a;
    const face = ref.faces[axis.index]!;
    // A face incidente: a de normal mais contrária à de referência.
    let incident = 0;
    inc.faces.forEach((f, i) => {
        if (dot(f.normal, face.normal) < dot(inc.faces[incident]!.normal, face.normal))
            incident = i;
    });
    let points: OutlinePoint[] = inc.faces[incident]!.loop.map((v, k) => ({
        point: inc.vertices[v]!,
        id: k,
        side: k,
    }));
    face.loop.forEach((v, k) => {
        const p = ref.vertices[v]!;
        const q = ref.vertices[face.loop[(k + 1) % face.loop.length]!]!;
        // O lado da face de referência: o plano que passa pela aresta, para fora do contorno.
        const side = unit(cross(sub(q, p), face.normal));
        points = clip(points, side, dot(side, p), k);
    });
    // A feição: as duas faces e a identidade do ponto no contorno.
    const facesId = ((refIsA ? 0 : 1) << 30) | (axis.index << 22) | (incident << 14);
    const contacts = points
        .map(({ point: p, id }) => {
            const gap = dot(face.normal, p) - face.offset;
            // O ponto em B: o do contorno de B (referência em A), ou a projeção na face de B (referência em B).
            return {
                point: refIsA ? p : sub(p, scale(face.normal, gap)),
                normal: refIsA ? neg(face.normal) : face.normal,
                depth: -gap,
                feature: (facesId | id) >>> 0,
            };
        })
        .filter((c) => -c.depth <= margin);
    return reduceManifold(contacts, face.normal);
}

// ── Convexos: GJK, EPA e os pontos por direções vizinhas ─────────────────────────────────────────────────────────

/** Um vértice da diferença de Minkowski A − B, com os pontos de A e de B que o formam. */
interface Vertex {
    readonly w: Vec3;
    readonly a: Vec3;
    readonly b: Vec3;
}

const supportOf = (a: PlacedShape, b: PlacedShape, dir: Vec3): Vertex => {
    const pa = worldSupport(a, dir);
    const pb = worldSupport(b, neg(dir));
    return { w: sub(pa, pb), a: pa, b: pb };
};

/** Iterações do GJK e do EPA e faces do politopo do EPA, no máximo. */
export const GJK_STEPS = 32;
export const EPA_STEPS = 32;
export const EPA_FACES = 64;
/** A folga, relativa ao alcance, com que o EPA dá a face por encostada na superfície da diferença. */
export const EPA_TOLERANCE = 1e-3;
/** A altura do tetraedro inicial, em relação ao lado da maior face dele, abaixo da qual ele conta como sem volume. */
export const EPA_FLAT = 1e-3;
/** Faces empatadas na menor distância conferidas ao fim, no máximo. */
export const EPA_TIES = 8;

/** O ponto do simplex mais perto da origem: os pesos dos vértices que ficam (os demais saem). */
function closestOnSimplex(simplex: Vertex[]): { weights: number[]; keep: number[] } {
    if (simplex.length === 1) return { weights: [1], keep: [0] };
    const [p0, p1, p2, p3] = simplex.map((v) => v.w) as [Vec3, Vec3, Vec3, Vec3];
    if (simplex.length === 2) {
        const d = sub(p1, p0);
        const t = Math.min(Math.max(-dot(p0, d) / Math.max(dot(d, d), 1e-300), 0), 1);
        if (t <= 0) return { weights: [1], keep: [0] };
        if (t >= 1) return { weights: [1], keep: [1] };
        return { weights: [1 - t, t], keep: [0, 1] };
    }
    const triangle = (i: number, j: number, k: number): { weights: number[]; keep: number[] } => {
        // O ponto do triângulo mais perto da origem, por regiões (Ericson, 5.1.5).
        const a = simplex[i]!.w;
        const b = simplex[j]!.w;
        const c = simplex[k]!.w;
        const ab = sub(b, a);
        const ac = sub(c, a);
        const d1 = -dot(ab, a);
        const d2 = -dot(ac, a);
        if (d1 <= 0 && d2 <= 0) return { weights: [1], keep: [i] };
        const d3 = -dot(ab, b);
        const d4 = -dot(ac, b);
        if (d3 >= 0 && d4 <= d3) return { weights: [1], keep: [j] };
        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) {
            const v = d1 / (d1 - d3);
            return { weights: [1 - v, v], keep: [i, j] };
        }
        const d5 = -dot(ab, c);
        const d6 = -dot(ac, c);
        if (d6 >= 0 && d5 <= d6) return { weights: [1], keep: [k] };
        const vb = d5 * d2 - d1 * d6;
        if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const w = d2 / (d2 - d6);
            return { weights: [1 - w, w], keep: [i, k] };
        }
        const va = d3 * d6 - d5 * d4;
        if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
            const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
            return { weights: [1 - w, w], keep: [j, k] };
        }
        const denom = 1 / (va + vb + vc);
        return { weights: [va * denom, vb * denom, vc * denom], keep: [i, j, k] };
    };
    if (simplex.length === 3) return triangle(0, 1, 2);
    // Tetraedro: se a origem está fora de alguma face, o mais perto entre as faces que a veem; senão, dentro.
    const faces: [number, number, number, number][] = [
        [0, 1, 2, 3],
        [0, 3, 1, 2],
        [0, 2, 3, 1],
        [1, 3, 2, 0],
    ];
    let best: { weights: number[]; keep: number[] } | null = null;
    let bestD = Infinity;
    const points = [p0, p1, p2, p3];
    for (const [i, j, k, opposite] of faces) {
        const n = cross(sub(points[j]!, points[i]!), sub(points[k]!, points[i]!));
        const side = dot(n, sub(points[opposite]!, points[i]!));
        const origin = -dot(n, points[i]!);
        // A origem do lado de fora desta face (o lado contrário ao do quarto vértice).
        if (side * origin >= 0 && Math.abs(side) > 1e-300) continue;
        const r = triangle(i, j, k);
        let p: Vec3 = [0, 0, 0];
        r.keep.forEach((v, m) => (p = add(p, scale(points[v]!, r.weights[m]!))));
        if (dot(p, p) < bestD) {
            bestD = dot(p, p);
            best = r;
        }
    }
    return best ?? { weights: [0.25, 0.25, 0.25, 0.25], keep: [0, 1, 2, 3] };
}

/** O que o GJK devolve: a distância (0 com as formas se tocando ou se penetrando), os pontos e o simplex final. */
export interface GjkResult {
    readonly distance: number;
    readonly pointA: Vec3;
    readonly pointB: Vec3;
    readonly simplex: readonly Vertex[];
    readonly overlap: boolean;
}

/** A distância entre duas formas convexas e os pontos mais próximos (GJK, com número fixo de iterações). */
export function gjk(a: PlacedShape, b: PlacedShape): GjkResult {
    let dir = sub(a.position, b.position);
    if (dot(dir, dir) < 1e-18) dir = [1, 0, 0];
    let simplex: Vertex[] = [supportOf(a, b, neg(dir))];
    let closest = simplex[0]!.w;
    let pointA = simplex[0]!.a;
    let pointB = simplex[0]!.b;
    for (let k = 0; k < GJK_STEPS; k++) {
        const d2 = dot(closest, closest);
        if (d2 < 1e-20) return { distance: 0, pointA, pointB, simplex, overlap: true };
        const v = supportOf(a, b, neg(closest));
        // O novo ponto não chega mais perto da origem: a distância convergiu.
        if (d2 - dot(v.w, closest) <= 1e-10 * d2 + 1e-14) break;
        simplex = [...simplex, v];
        const r = closestOnSimplex(simplex);
        if (r.keep.length === 4) return { distance: 0, pointA, pointB, simplex, overlap: true };
        const kept = r.keep.map((i) => simplex[i]!);
        closest = [0, 0, 0];
        pointA = [0, 0, 0];
        pointB = [0, 0, 0];
        kept.forEach((vertex, m) => {
            closest = add(closest, scale(vertex.w, r.weights[m]!));
            pointA = add(pointA, scale(vertex.a, r.weights[m]!));
            pointB = add(pointB, scale(vertex.b, r.weights[m]!));
        });
        simplex = kept;
    }
    const distance = length(closest);
    return { distance, pointA, pointB, simplex, overlap: distance < 1e-10 };
}

/**
 * A penetração de duas formas que se cobrem: a profundidade, a normal (de B para A) e os pontos (EPA). O simplex do
 * GJK vira um tetraedro com a origem dentro ou sobre uma face, de faces viradas para fora pela ordem dos vértices; a
 * cada passo, a face mais perto da origem cresce até o ponto de apoio na direção dela (as faces que o ponto vê saem e
 * o horizonte delas fecha com ele). Número fixo de passos e de faces.
 */
export function epa(
    a: PlacedShape,
    b: PlacedShape,
    start: readonly Vertex[],
): { depth: number; normal: Vec3; pointA: Vec3; pointB: Vec3 } {
    const vertices: Vertex[] = [...start];
    // O tetraedro de partida: ao segmento juntam-se dois pontos de apoio em direções perpendiculares a ele; ao
    // triângulo, um, do lado em que houver volume. A origem fica dentro ou sobre uma face (o EPA cresce a partir dela).
    const volume = (v: Vertex): number =>
        Math.abs(
            dot(
                cross(sub(vertices[1]!.w, vertices[0]!.w), sub(vertices[2]!.w, vertices[0]!.w)),
                sub(v.w, vertices[0]!.w),
            ),
        );
    if (vertices.length === 4) {
        // O tetraedro sem volume (os quatro pontos numa face plana da diferença — duas faces que se tocam): as faces
        // dele não têm lado de fora confiável. Fica o triângulo de maior área, e o quarto ponto vem do apoio do lado em
        // que há volume, abaixo.
        let omit = 3;
        let widest = -1;
        let height = 0;
        for (let o = 0; o < 4; o++) {
            const [i, j, k] = [(o + 1) % 4, (o + 2) % 4, (o + 3) % 4];
            const n = cross(
                sub(vertices[j]!.w, vertices[i]!.w),
                sub(vertices[k]!.w, vertices[i]!.w),
            );
            const area = length(n);
            if (area > widest) {
                widest = area;
                omit = o;
                height =
                    Math.abs(dot(n, sub(vertices[o]!.w, vertices[i]!.w))) / Math.max(area, 1e-300);
            }
        }
        if (height <= EPA_FLAT * Math.sqrt(Math.max(widest, 0))) vertices.splice(omit, 1);
    }
    // As formas só se tocam (o simplex não tem volume a procurar): a direção dos centros.
    const touching = (): { depth: number; normal: Vec3; pointA: Vec3; pointB: Vec3 } => {
        const normal = unit(sub(a.position, b.position));
        const point = worldSupport(a, neg(normal));
        return { depth: 0, normal, pointA: point, pointB: point };
    };
    if (vertices.length === 2) {
        const span = sub(vertices[1]!.w, vertices[0]!.w);
        if (dot(span, span) <= 1e-24) return touching();
        const d = unit(sub(vertices[1]!.w, vertices[0]!.w));
        const helper: Vec3 = Math.abs(d[0]) < 0.57 ? [1, 0, 0] : [0, 1, 0];
        const u = unit(cross(d, helper));
        const v = cross(d, u);
        let best = supportOf(a, b, u);
        let area = 0;
        for (const angle of [0, 1, 2, 3, 4, 5].map((k) => (k * Math.PI) / 3)) {
            const candidate = supportOf(
                a,
                b,
                add(scale(u, Math.cos(angle)), scale(v, Math.sin(angle))),
            );
            const size = length(cross(d, sub(candidate.w, vertices[0]!.w)));
            if (size > area) {
                area = size;
                best = candidate;
            }
        }
        vertices.push(best);
    }
    if (vertices.length === 3) {
        const n = cross(sub(vertices[1]!.w, vertices[0]!.w), sub(vertices[2]!.w, vertices[0]!.w));
        if (dot(n, n) <= 1e-24) return touching();
        const up = supportOf(a, b, n);
        const down = supportOf(a, b, neg(n));
        vertices.push(volume(up) >= volume(down) ? up : down);
    }
    interface Face {
        v: [number, number, number];
        normal: Vec3;
        distance: number;
    }
    const face = (i: number, j: number, k: number): Face | null => {
        const n = cross(sub(vertices[j]!.w, vertices[i]!.w), sub(vertices[k]!.w, vertices[i]!.w));
        const l = length(n);
        if (l <= 1e-300) return null;
        const normal = scale(n, 1 / l);
        return { v: [i, j, k], normal, distance: dot(normal, vertices[i]!.w) };
    };
    // As faces do tetraedro viradas para fora: o quarto vértice fica atrás de cada uma.
    let faces: Face[] = [];
    if (vertices.length === 4)
        for (const [i, j, k, opposite] of [
            [0, 1, 2, 3],
            [0, 3, 1, 2],
            [0, 2, 3, 1],
            [1, 3, 2, 0],
        ] as [number, number, number, number][]) {
            const f = face(i, j, k);
            if (f === null) continue;
            const behind = dot(f.normal, sub(vertices[opposite]!.w, vertices[i]!.w));
            if (Math.abs(behind) <= 1e-12) continue;
            faces.push(behind < 0 ? f : face(i, k, j)!);
        }
    if (faces.length < 4) return touching();
    let closest = faces[0]!;
    for (let step = 0; step < EPA_STEPS; step++) {
        closest = faces.reduce((best, f) => (f.distance < best.distance ? f : best), faces[0]!);
        const v = supportOf(a, b, closest.normal);
        const reach = dot(v.w, closest.normal);
        // A face já está na superfície da diferença (a folga relativa ao alcance), ou o politopo está cheio.
        if (reach - closest.distance <= EPA_TOLERANCE * reach + 1e-9) break;
        if (faces.length + 2 > EPA_FACES) break;
        const at = vertices.length;
        vertices.push(v);
        // As faces que o ponto novo vê saem; o horizonte delas (as arestas sem vizinha vista) fecha com o ponto, na
        // ordem da aresta — a face nova fica virada para fora.
        const visible = faces.filter((f) => dot(f.normal, sub(v.w, vertices[f.v[0]]!.w)) > 0);
        const edges = new Map<string, [number, number]>();
        for (const f of visible)
            for (let k = 0; k < 3; k++) {
                const p = f.v[k]!;
                const q = f.v[(k + 1) % 3]!;
                if (edges.has(`${q},${p}`)) edges.delete(`${q},${p}`);
                else edges.set(`${p},${q}`, [p, q]);
            }
        const next = faces.filter((f) => !visible.includes(f));
        let sound = true;
        for (const [p, q] of edges.values()) {
            const f = face(p, q, at);
            // Uma face nova sem área, ou com a origem do lado de fora: o ponto caiu sobre faces coplanares (as partes
            // planas da diferença) e o horizonte não fechou. O politopo fica como estava, com a face mais próxima dele.
            if (f === null || f.distance < -1e-9) {
                sound = false;
                break;
            }
            next.push(f);
        }
        if (!sound || next.length < 4) break;
        faces = next;
    }
    // A face mais próxima do politopo final. Com uma forma de face plana, várias faces do politopo ficam no mesmo plano
    // (à mesma distância): entre as que empatam e estão na superfície da diferença (o ponto de apoio na direção delas
    // não vai além), vale a que contém a projeção da origem — a de ponto mais próximo (preso ao triângulo) mais perto.
    // Os pontos do par saem dos pesos dos três vértices dela. A profundidade é o alcance da diferença na direção da
    // face: igual à distância dela na superfície, e a translação que de fato separa as formas quando o orçamento acabou
    // antes (a distância da face, ainda por dentro, ficaria aquém).
    const reachOf = (f: Face): number => dot(supportOf(a, b, f.normal).w, f.normal);
    const witness = (f: Face): { at: Vec3; onA: Vec3; onB: Vec3 } => {
        const used = f.v.map((i) => vertices[i]!);
        const r = closestOnSimplex(used);
        let at: Vec3 = [0, 0, 0];
        let onA: Vec3 = [0, 0, 0];
        let onB: Vec3 = [0, 0, 0];
        r.keep.forEach((m, n) => {
            at = add(at, scale(used[m]!.w, r.weights[n]!));
            onA = add(onA, scale(used[m]!.a, r.weights[n]!));
            onB = add(onB, scale(used[m]!.b, r.weights[n]!));
        });
        return { at, onA, onB };
    };
    const nearest = faces.reduce((best, f) => (f.distance < best.distance ? f : best), faces[0]!);
    closest = nearest;
    let depth = reachOf(nearest);
    let least = Infinity;
    let tried = 0;
    let settled = false;
    for (const f of faces) {
        if (f.distance > nearest.distance + EPA_TOLERANCE * Math.abs(nearest.distance) + 1e-9)
            continue;
        if (tried >= EPA_TIES) break;
        tried++;
        const reach = reachOf(f);
        if (reach - f.distance > EPA_TOLERANCE * reach + 1e-9) continue;
        const far = length(witness(f).at);
        if (far >= least) continue;
        least = far;
        closest = f;
        depth = reach;
        settled = true;
    }
    if (!settled) {
        // O orçamento acabou com o politopo ainda por dentro (uma forma curva): nenhuma face próxima está na
        // superfície. Vale a direção de menor alcance entre as faces — a menor translação que se sabe que separa.
        for (const f of faces) {
            const reach = reachOf(f);
            if (reach < depth) {
                depth = reach;
                closest = f;
            }
        }
    }
    const { onA: pointA, onB: pointB } = witness(closest);
    return {
        depth: Math.max(depth, closest.distance),
        normal: neg(closest.normal),
        pointA,
        pointB,
    };
}

/** O ângulo (tangente) das direções vizinhas da normal de que saem os pontos do contato. */
export const MANIFOLD_TILT = 0.1;
/**
 * A fração da maior medida das formas abaixo da qual dois pontos de um contato contam como o mesmo: acima do erro do
 * ponto que o EPA devolve numa forma curva (a tolerância dele), para o ponto mais fundo não repetir o da borda ao lado.
 */
export const MANIFOLD_DISTINCT = 1e-2;

/**
 * Duas formas convexas quaisquer: a direção e a distância pelo GJK (pelo EPA, se se cobrem); os pontos do contato pelas
 * quatro direções vizinhas da normal — o ponto de apoio de A em cada uma, com a profundidade pela distância de B nele,
 * e o de B, com a de A —, mais o par de pontos mais próximos, reduzidos a quatro.
 */
export function convexPair(a: PlacedShape, b: PlacedShape, margin: number): PairContact[] {
    // O GJK e o EPA rodam sobre os núcleos das formas (sem o arredondamento) e o arredondamento das duas entra depois:
    // com os núcleos afastados — a penetração menor que o arredondamento — a distância é exata e o EPA não roda (numa
    // superfície arredondada ele não chega ao fim no orçamento).
    const core = (s: PlacedShape): PlacedShape => ({
        ...s,
        dims: [s.dims[0] ?? 0, s.dims[1] ?? 0, s.dims[2] ?? 0, 0],
    });
    const [roundA, roundB] = [a.dims[3] ?? 0, b.dims[3] ?? 0];
    const [coreA, coreB] = [core(a), core(b)];
    const g = gjk(coreA, coreB);
    const size = MANIFOLD_DISTINCT * Math.max(...a.dims.slice(0, 3), ...b.dims.slice(0, 3), 1e-6);
    let normal: Vec3;
    const candidates: PairContact[] = [];
    // O ponto do EPA faltou: o ponto de apoio mais fundo leva a profundidade dele.
    let deep: number | undefined;
    if (g.overlap) {
        const e = epa(coreA, coreB, g.simplex);
        // Sem direção (o politopo degenerou), a que afasta os centros.
        normal = unit(sub(a.position, b.position));
        if (Math.abs(dot(e.normal, e.normal) - 1) < 1e-3) normal = e.normal;
        const depth = e.depth + roundA + roundB;
        // O ponto do EPA vale se está mesmo no contato (em B e dentro de A): numa pose degenerada — vértice contra
        // vértice, faces que empatam — os pesos dele podem cair longe; aí o ponto mais fundo é o de apoio, abaixo.
        const atB = add(e.pointB, scale(normal, roundB));
        const onA = worldDistance(a, atB).dist;
        const onB = worldDistance(b, atB).dist;
        if (onA < size && Math.abs(onB) < size)
            candidates.push({ point: atB, normal, depth, feature: 0 });
        else deep = depth;
    } else {
        const gap = g.distance - roundA - roundB;
        if (gap > margin) return [];
        normal = unit(sub(g.pointA, g.pointB));
        candidates.push({
            point: add(g.pointB, scale(normal, roundB)),
            normal,
            depth: -gap,
            feature: 0,
        });
    }
    // O ponto de A mais para dentro de B na direção do contato, com a distância de B nele; e o de B, com a de A.
    {
        const pa = worldSupport(a, neg(normal));
        let onB = worldDistance(b, pa).dist;
        const pb = worldSupport(b, normal);
        let onA = worldDistance(a, pb).dist;
        const atB = sub(pa, scale(normal, onB));
        if (deep !== undefined) {
            if (onB <= onA) onB = -deep;
            else onA = -deep;
        }
        candidates.push({ point: atB, normal, depth: -onB, feature: 9 });
        candidates.push({ point: pb, normal, depth: -onA, feature: 10 });
    }
    // Dois eixos perpendiculares à normal.
    const helper: Vec3 = Math.abs(normal[0]) < 0.57 ? [1, 0, 0] : [0, 1, 0];
    const t1 = unit(cross(normal, helper));
    const t2 = cross(normal, t1);
    for (let k = 0; k < 4; k++) {
        const tilt = add(
            scale(t1, (k & 1) !== 0 ? MANIFOLD_TILT : -MANIFOLD_TILT),
            scale(t2, (k & 2) !== 0 ? MANIFOLD_TILT : -MANIFOLD_TILT),
        );
        // O ponto de A voltado para B numa direção vizinha, e a distância de B nele.
        const pa = worldSupport(a, sub(tilt, normal));
        const onB = worldDistance(b, pa);
        candidates.push({
            point: sub(pa, scale(normal, onB.dist)),
            normal,
            depth: -onB.dist,
            feature: 1 + k,
        });
        // O de B voltado para A, e a distância de A nele.
        const pb = worldSupport(b, add(tilt, normal));
        const onA = worldDistance(a, pb);
        candidates.push({ point: pb, normal, depth: -onA.dist, feature: 5 + k });
    }
    // Os que estão a menos de `margin` e não repetem um já tomado (a esfera dá o mesmo ponto nas quatro direções).
    const kept: PairContact[] = [];
    for (const c of candidates) {
        if (-c.depth > margin) continue;
        if (kept.some((k) => length(sub(k.point, c.point)) < size)) continue;
        kept.push(c);
    }
    return reduceManifold(kept, normal);
}

/** Os contatos de um par de formas de caixa finita, pela classe dele. */
export function shapePair(a: PlacedShape, b: PlacedShape, margin: number): PairContact[] {
    const kind = pairClass(a, b);
    if (kind === 'point') return pointPair(a, b).filter((c) => -c.depth <= margin);
    if (kind === 'segment') return segmentPair(a, b, margin).filter((c) => -c.depth <= margin);
    if (kind === 'polyhedra') return polyhedraPair(a, b, margin);
    return convexPair(a, b, margin);
}

/**
 * Um plano contra uma forma. A esfera: o ponto mais baixo. A cápsula: as duas pontas do eixo (as que estão a até
 * `margin` do plano). As demais: os pontos de apoio em quatro direções vizinhas de −n (a face apoiada dá quatro, a
 * aresta dois, o canto um).
 */
export function planePair(a: PlacedShape, n: Vec3, offset: number, margin: number): PairContact[] {
    if (a.kind === 'sphere' || a.kind === 'capsule') {
        const radius = a.kind === 'sphere' ? a.dims[0]! : a.dims[1]!;
        const centers = a.kind === 'sphere' ? [a.position] : capsuleAxis(a);
        return centers
            .map((c, k) => {
                const gap = dot(n, c) - offset - radius;
                return {
                    point: sub(c, scale(n, gap + radius)),
                    normal: n,
                    depth: -gap,
                    feature: k,
                };
            })
            .filter((c) => -c.depth <= margin);
    }
    const helper: Vec3 = Math.abs(n[0]) < 0.57 ? [1, 0, 0] : [0, 1, 0];
    const t1 = unit(cross(n, helper));
    const t2 = cross(n, t1);
    const size = MANIFOLD_DISTINCT * Math.max(...a.dims.slice(0, 3), 1e-6);
    const kept: PairContact[] = [];
    for (let k = 0; k < 4; k++) {
        const tilt = add(
            scale(t1, (k & 1) !== 0 ? MANIFOLD_TILT : -MANIFOLD_TILT),
            scale(t2, (k & 2) !== 0 ? MANIFOLD_TILT : -MANIFOLD_TILT),
        );
        const p = worldSupport(a, sub(tilt, n));
        const gap = dot(n, p) - offset;
        if (gap > margin) continue;
        if (kept.some((c) => length(sub(add(c.point, scale(n, -c.depth)), p)) < size)) continue;
        kept.push({ point: sub(p, scale(n, gap)), normal: n, depth: -gap, feature: k });
    }
    return kept;
}
