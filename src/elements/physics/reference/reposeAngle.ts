/**
 * As referências do monte de grãos (spec 045, T085), em f64, sem o código do motor: o ângulo de repouso de um material
 * granular sem coesão pelo talude infinito de Coulomb, e a medida do ângulo do flanco de um monte a partir das
 * posições dos grãos.
 */

const DEGREES = 180 / Math.PI;

/**
 * O ângulo de repouso (graus) de um material sem coesão de ângulo de atrito interno `frictionAngle` (graus): no talude
 * infinito de Coulomb, uma camada de inclinação β fica parada enquanto tan β ≤ tan φ — o maior talude estável é β = φ.
 */
export function reposeAngle(frictionAngle: number): number {
    if (!(frictionAngle >= 0 && frictionAngle < 90))
        throw new RangeError(`reposeAngle: φ = ${frictionAngle}° fora de [0, 90).`);
    return frictionAngle;
}

/** O flanco medido de um monte: o ângulo (graus), a altura do topo e os anéis usados no ajuste. */
export interface PileFlank {
    readonly angle: number;
    readonly height: number;
    readonly rings: number;
}

/**
 * O ângulo do flanco de um monte axissimétrico em volta do eixo vertical por (`center[0]`, `center[1]`) (x, z), sobre
 * o chão em `floor` (y): a superfície do monte é a maior altura dos grãos em cada anel de largura `ring` (m); o ângulo
 * sai da reta de mínimos quadrados da altura contra o raio nos anéis entre `low` e `high` da altura do topo (a parte
 * reta do flanco, sem o topo arredondado nem o pé espalhado).
 */
export function pileFlankAngle(
    points: readonly (readonly number[])[],
    center: readonly [number, number],
    floor: number,
    ring: number,
    low = 0.2,
    high = 0.8,
): PileFlank {
    const top = new Map<number, number>();
    for (const p of points) {
        const r = Math.hypot(p[0]! - center[0], p[2]! - center[1]);
        const k = Math.floor(r / ring);
        top.set(k, Math.max(top.get(k) ?? -Infinity, p[1]! - floor));
    }
    const height = Math.max(0, ...top.values());
    let n = 0;
    let sr = 0;
    let sh = 0;
    let srr = 0;
    let srh = 0;
    for (const [k, h] of top) {
        if (h < low * height || h > high * height) continue;
        const r = (k + 0.5) * ring;
        n++;
        sr += r;
        sh += h;
        srr += r * r;
        srh += r * h;
    }
    const denominator = n * srr - sr * sr;
    if (n < 2 || denominator <= 0) return { angle: NaN, height, rings: n };
    const slope = (n * srh - sr * sh) / denominator;
    return { angle: Math.atan(-slope) * DEGREES, height, rings: n };
}
