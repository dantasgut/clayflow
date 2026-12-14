import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/**
 * A flexão entre dois triângulos vizinhos (spec 045, T071): a dobradiça da aresta `c`–`d` com as asas `a` (do triângulo
 * `a, c, d`) e `b` (do triângulo `b, d, c`). A restrição é o ângulo diedro com sinal, C = θ − θ₀, resolvida pelo XPBD
 * (`bending_solve.wgsl`) junto das arestas do corpo, uma cor depois da outra (as da mesma cor não compartilham
 * partícula). Os índices são slots do pool de partículas (resolvidos pela C2 a partir dos do corpo).
 */
export const BendingConstraintSchema = new StructSchema('BendingConstraint', {
    /** A asa do primeiro triângulo. */
    a: FieldType.u32,
    /** A asa do segundo triângulo. */
    b: FieldType.u32,
    /** O começo da aresta da dobradiça. */
    c: FieldType.u32,
    /** O fim da aresta da dobradiça. */
    d: FieldType.u32,
    /** O ângulo diedro de repouso (rad, com sinal; 0 = plano). */
    rest_angle: FieldType.f32,
    /** A complacência (1 / rigidez da dobradiça, rad²/J). */
    compliance: FieldType.f32,
    /** A cor da dobradiça no corpo. */
    color: FieldType.u32,
    /** O multiplicador acumulado no substep (escrito pela GPU; 0 na criação). */
    lambda: FieldType.f32,
    /**
     * A deformação de ruptura (spec 045, T089): a dobradiça cai quando um dos pares de nós dela (a aresta `c`–`d` e as
     * quatro das asas) estica além do limite. 0 nunca cai; negativa, caída.
     */
    break_strain: FieldType.f32,
    /** A energia da dobradiça no momento em que caiu (J). */
    released: FieldType.f32,
    /** Os comprimentos de repouso dos pares: `c`–`d`, `a`–`c`, `a`–`d`, `b`–`c`, `b`–`d` (m). */
    rest_cd: FieldType.f32,
    rest_ac: FieldType.f32,
    rest_ad: FieldType.f32,
    rest_bc: FieldType.f32,
    rest_bd: FieldType.f32,
    _pad0: FieldType.u32,
});

/**
 * O teto das cores das dobradiças de um corpo: cada uma toca 4 partículas, e a coloração gulosa de uma malha regular
 * pede mais cores que a das arestas (medido: 13 a 16 nas malhas em grade); a fila de cores no grupo de trabalho tem este
 * tamanho.
 */
export const XPBD_BEND_COLORS = 32;

type Vec3 = readonly [number, number, number];

const sub = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const dot = (p: Vec3, q: Vec3): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p: Vec3, q: Vec3): Vec3 => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
];

/**
 * O ângulo diedro com sinal da dobradiça (rad, em (−π, π]): o das normais dos triângulos `a, c, d` e `b, d, c`, positivo
 * quando gira em volta de `d − c` pela regra da mão direita. O mesmo cálculo do kernel, em f64: o ângulo de repouso.
 */
export function dihedralAngle(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
    const e = sub(d, c);
    const n1 = cross(sub(c, a), sub(d, a));
    const n2 = cross(sub(d, b), sub(c, b));
    return Math.atan2(dot(cross(n1, n2), e) / Math.sqrt(dot(e, e)), dot(n1, n2));
}
