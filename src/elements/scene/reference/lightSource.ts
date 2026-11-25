// Referência f64 da fonte de uma luz (spec 042, R2): o ponto da fonte para uma amostra, o ângulo sólido dela vista de
// um ponto e a interseção de um raio com ela, por forma — disco, retângulo e esfera. É o espelho de
// `light_source.wgsl`; a produção não a importa.

type V3 = readonly [number, number, number];

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => mul(a, 1 / (len(a) || 1));

/** Uma fonte com área: o centro, a normal do lado que emite e o eixo da largura (disco e retângulo), e as medidas. */
export interface SourceShape {
    readonly shape: 'disc' | 'rect' | 'sphere';
    readonly center: V3;
    /** A normal unitária do lado que emite (disco e retângulo). */
    readonly normal: V3;
    /** O eixo unitário da largura, perpendicular à normal (retângulo). */
    readonly axis: V3;
    /** O raio (disco, esfera) ou a meia largura (retângulo). */
    readonly a: number;
    /** A meia altura (retângulo). */
    readonly b: number;
}

/** Uma amostra da fonte vista de um ponto: a direção para ela, a distância e o peso geométrico. */
export interface SourceSample {
    /** A direção unitária do ponto para a amostra. */
    readonly l: V3;
    readonly dist: number;
    /**
     * O ângulo sólido que a amostra representa (sr): a irradiância de uma fonte de luminância `L` numa superfície de
     * normal `n` é a média de `L · weight · max(n · l, 0)` sobre as amostras.
     */
    readonly weight: number;
}

/** Uma base ortonormal em volta de `w`. */
function basis(w: V3): [V3, V3] {
    const away: V3 = Math.abs(w[0]) < 0.5 ? [1, 0, 0] : [0, 1, 0];
    const u = unit(cross(away, w));
    return [u, cross(w, u)];
}

/**
 * A amostra `u` (em [0, 1)²) da fonte vista de `p`. Disco e retângulo: um ponto uniforme na área, com o peso
 * `área · cos(na fonte) / dist²` (zero atrás do lado que emite). Esfera: uma direção uniforme no cone que ela ocupa
 * vista de `p`, com o peso do ângulo sólido do cone.
 */
export function sourceSample(s: SourceShape, p: V3, u: readonly [number, number]): SourceSample {
    if (s.shape === 'sphere') {
        const to = sub(s.center, p);
        const d = len(to);
        const w = unit(to);
        // Dentro da esfera, ela ocupa todas as direções.
        const sin2 = d > s.a ? (s.a * s.a) / (d * d) : 1;
        const cosMax = d > s.a ? Math.sqrt(1 - sin2) : -1;
        const cosT = 1 - u[0] * (1 - cosMax);
        const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
        const phi = 2 * Math.PI * u[1];
        const [bu, bv] = basis(w);
        const l = unit(
            add(add(mul(bu, sinT * Math.cos(phi)), mul(bv, sinT * Math.sin(phi))), mul(w, cosT)),
        );
        // A distância até a superfície da esfera nessa direção.
        const b = dot(to, l);
        const disc = Math.max(0, b * b - (d * d - s.a * s.a));
        const dist = d > s.a ? b - Math.sqrt(disc) : b + Math.sqrt(disc);
        return { l, dist, weight: 2 * Math.PI * (1 - cosMax) };
    }
    const other = cross(s.normal, s.axis);
    let x: number;
    let y: number;
    let area: number;
    if (s.shape === 'rect') {
        x = (2 * u[0] - 1) * s.a;
        y = (2 * u[1] - 1) * s.b;
        area = 4 * s.a * s.b;
    } else {
        const r = s.a * Math.sqrt(u[0]);
        const phi = 2 * Math.PI * u[1];
        x = r * Math.cos(phi);
        y = r * Math.sin(phi);
        area = Math.PI * s.a * s.a;
    }
    const point = add(s.center, add(mul(s.axis, x), mul(other, y)));
    const to = sub(point, p);
    const dist = len(to);
    const l = unit(to);
    const facing = Math.max(0, -dot(l, s.normal));
    return { l, dist, weight: (area * facing) / Math.max(dist * dist, 1e-12) };
}

/**
 * A distância ao longo do raio `(o, d)` (unitário) até a fonte, antes de `tmax`; `undefined` se não a atinge. Disco e
 * retângulo só pelo lado que emite.
 */
export function sourceHit(s: SourceShape, o: V3, d: V3, tmax: number): number | undefined {
    if (s.shape === 'sphere') {
        const to = sub(s.center, o);
        const b = dot(to, d);
        const c = dot(to, to) - s.a * s.a;
        const disc = b * b - c;
        if (disc < 0) return undefined;
        const root = Math.sqrt(disc);
        const t = b - root > 1e-9 ? b - root : b + root;
        return t > 1e-9 && t < tmax ? t : undefined;
    }
    const facing = dot(d, s.normal);
    if (facing >= -1e-9) return undefined;
    const t = dot(sub(s.center, o), s.normal) / facing;
    if (t <= 1e-9 || t >= tmax) return undefined;
    const q = sub(add(o, mul(d, t)), s.center);
    const x = dot(q, s.axis);
    const y = dot(q, cross(s.normal, s.axis));
    if (s.shape === 'rect') return Math.abs(x) <= s.a && Math.abs(y) <= s.b ? t : undefined;
    return x * x + y * y <= s.a * s.a ? t : undefined;
}

/** O ângulo sólido de um triângulo esférico pelos vértices unitários (Van Oosterom e Strackee, 1983). */
function triangleSolidAngle(a: V3, b: V3, c: V3): number {
    const numerator = Math.abs(dot(a, cross(b, c)));
    const denominator = 1 + dot(a, b) + dot(b, c) + dot(c, a);
    return 2 * Math.atan2(numerator, denominator);
}

/**
 * O ângulo sólido da fonte vista de `p` (sr), pelo lado que emite: a esfera pela fórmula do cone; o retângulo por dois
 * triângulos esféricos (exato); o disco por um leque de `segments` triângulos (converge ao exato).
 */
export function sourceSolidAngle(s: SourceShape, p: V3, segments = 4096): number {
    if (s.shape === 'sphere') {
        const d = len(sub(s.center, p));
        if (d <= s.a) return 4 * Math.PI;
        return 2 * Math.PI * (1 - Math.sqrt(1 - (s.a * s.a) / (d * d)));
    }
    if (dot(sub(p, s.center), s.normal) <= 0) return 0;
    const other = cross(s.normal, s.axis);
    const at = (x: number, y: number): V3 =>
        unit(sub(add(s.center, add(mul(s.axis, x), mul(other, y))), p));
    if (s.shape === 'rect') {
        const c00 = at(-s.a, -s.b);
        const c10 = at(s.a, -s.b);
        const c11 = at(s.a, s.b);
        const c01 = at(-s.a, s.b);
        return triangleSolidAngle(c00, c10, c11) + triangleSolidAngle(c00, c11, c01);
    }
    const centre = at(0, 0);
    let sum = 0;
    for (let k = 0; k < segments; k++) {
        const a0 = (2 * Math.PI * k) / segments;
        const a1 = (2 * Math.PI * (k + 1)) / segments;
        sum += triangleSolidAngle(
            centre,
            at(s.a * Math.cos(a0), s.a * Math.sin(a0)),
            at(s.a * Math.cos(a1), s.a * Math.sin(a1)),
        );
    }
    return sum;
}
