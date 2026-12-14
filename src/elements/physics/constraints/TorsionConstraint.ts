import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/**
 * Um segmento de haste de Cosserat (spec 045, T072): o pedaço rígido entre as partículas `i` e `j` de uma `Rod`, com a
 * orientação do referencial material dele (o terceiro eixo ao longo do segmento). Duas restrições por segmento,
 * resolvidas juntas em cada haste pelo solver direto (`torsion_solve.wgsl`; Deul, Kugelstadt, Weiler e Bender 2018,
 * "Direct Position-Based Solver for Stiff Rods"):
 *  - estiramento e cisalhamento: Rᵀ(xⱼ − xᵢ) − l·e₃ = 0, no referencial do segmento (os dois primeiros componentes são o
 *    cisalhamento; o terceiro, o estiramento), com a complacência de cada um;
 *  - flexão e torção, com o segmento seguinte: Im(q̄ₖ qₖ₊₁) − Ω₀ = 0 (o vetor de Darboux; os dois primeiros
 *    componentes são a flexão, o terceiro a torção).
 * Os segmentos de uma haste ocupam slots seguidos do pool, na ordem da cadeia.
 */
export const RodSegmentSchema = new StructSchema('RodSegment', {
    /** A orientação no começo do substep (x, y, z, w). */
    q: FieldType.vec4f,
    /** A orientação prevista no substep, corrigida pelo solver. */
    pred: FieldType.vec4f,
    /** A velocidade angular (rad/s, mundo; `w` sem uso). */
    omega: FieldType.vec4f,
    /** O inverso da inércia no referencial do segmento (flexão, flexão, torção; 0 = orientação fixa). */
    inertia: FieldType.vec4f,
    /** O vetor de Darboux de repouso com o segmento seguinte (o quatérnio relativo, com `w ≥ 0`). */
    rest: FieldType.vec4f,
    /** As complacências do estiramento e do cisalhamento (cisalhamento, cisalhamento, estiramento; m/N). */
    stretch: FieldType.vec4f,
    /** As complacências da flexão e da torção com o seguinte (flexão, flexão, torção; 1/(N·m)). */
    bend: FieldType.vec4f,
    /** Os multiplicadores acumulados do estiramento e do cisalhamento no substep. */
    lambda_s: FieldType.vec4f,
    /** Os multiplicadores acumulados da flexão e da torção no substep. */
    lambda_b: FieldType.vec4f,
    /** A partícula do começo do segmento. */
    i: FieldType.u32,
    /** A partícula do fim. */
    j: FieldType.u32,
    /** 1 se o segmento seguinte da cadeia existe e a junta tem flexão (o slot seguinte do pool). */
    has_next: FieldType.u32,
    /** O comprimento de repouso (m). */
    rest_length: FieldType.f32,
    /**
     * A deformação de ruptura (spec 045, T089): o segmento esticado além do limite rompe — sem estiramento e sem as
     * juntas com os vizinhos. 0 nunca rompe; negativa, rompido.
     */
    break_strain: FieldType.f32,
    /** A energia do estiramento no momento da ruptura (J). */
    released: FieldType.f32,
    _pad0: FieldType.u32,
    _pad1: FieldType.u32,
});

/**
 * O rascunho do solver direto por segmento: a inversa do bloco 6 × 6 da eliminação (9 vetores) e o lado direito, depois
 * a solução (2 vetores).
 */
export const RodScratchSchema = new StructSchema('RodScratch', { v: FieldType.vec4f });

/** Os vetores de rascunho por segmento (`RodScratchSchema`). */
export const ROD_SCRATCH_PER_SEGMENT = 11;

type Quat = [number, number, number, number];
type Vec3 = readonly [number, number, number];

const qmul = (a: Quat, b: Quat): Quat => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** O giro mínimo que leva a direção `a` à `b` (unitárias); para opostas, meia volta em torno de um eixo perpendicular. */
function fromTo(a: Vec3, b: Vec3): Quat {
    const c: Vec3 = [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
    const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if (d < -1 + 1e-12) {
        const axis: Vec3 = Math.abs(a[0]) < 0.9 ? [0, -a[2], a[1]] : [a[2], 0, -a[0]];
        const n = Math.hypot(...axis);
        return [axis[0] / n, axis[1] / n, axis[2] / n, 0];
    }
    const q: Quat = [c[0], c[1], c[2], 1 + d];
    const n = Math.hypot(...q);
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/**
 * Os referenciais materiais de uma cadeia de pontos (f64): o do primeiro segmento leva e₃ à direção dele pelo giro
 * mínimo, e cada seguinte é o anterior transportado em paralelo (o giro mínimo entre as duas direções) — sem torção na
 * forma inicial. Mais o vetor de Darboux de repouso de cada junta (o quatérnio relativo com `w ≥ 0`).
 */
export function rodFrames(position: ArrayLike<number>): { frames: Quat[]; darboux: Quat[] } {
    const n = position.length / 3;
    const dirs: Vec3[] = [];
    for (let k = 0; k + 1 < n; k++) {
        const d: Vec3 = [
            position[3 * k + 3]! - position[3 * k]!,
            position[3 * k + 4]! - position[3 * k + 1]!,
            position[3 * k + 5]! - position[3 * k + 2]!,
        ];
        const len = Math.hypot(...d);
        dirs.push([d[0] / len, d[1] / len, d[2] / len]);
    }
    const frames: Quat[] = [];
    let q = fromTo([0, 0, 1], dirs[0]!);
    frames.push(q);
    for (let k = 1; k < dirs.length; k++) {
        q = qmul(fromTo(dirs[k - 1]!, dirs[k]!), q);
        const m = Math.hypot(...q);
        q = [q[0] / m, q[1] / m, q[2] / m, q[3] / m];
        frames.push(q);
    }
    const darboux: Quat[] = [];
    for (let k = 0; k + 1 < frames.length; k++) {
        const a = frames[k]!;
        const o = qmul([-a[0], -a[1], -a[2], a[3]], frames[k + 1]!);
        darboux.push(o[3] < 0 ? [-o[0], -o[1], -o[2], -o[3]] : o);
    }
    return { frames, darboux };
}
