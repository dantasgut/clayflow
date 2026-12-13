import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Collider } from './Collider';
import { convexHull, type ConvexHull } from './convexHull';

/**
 * Vértices e faces que um casco pode ter (o orçamento dos laços da GPU sobre ele): um casco de V vértices tem até
 * 2V − 4 faces (todas triângulos).
 */
export const HULL_MAX_VERTICES = 64;
export const HULL_MAX_FACES = 128;
/** Lados que uma face do casco pode ter. */
export const HULL_MAX_LOOP = 32;

/** Dado de um `ConvexCollider`. */
export interface ConvexColliderData {
    /** A meia medida da caixa do casco (x, y, z) e, em `w`, o raio de arredondamento. */
    dims: number[];
    /** O centro da caixa do casco (local ao corpo dono, ou de mundo sem dono). */
    center: number[];
    /** Rotação (quatérnio x, y, z, w) no corpo dono, ou no mundo sem dono. */
    rotation: number[];
}

/** Opções de `ConvexCollider`. */
export interface ConvexColliderOptions {
    /** Os pontos (x, y, z seguidos), no referencial do colisor: a forma é o casco convexo deles. */
    readonly points: readonly number[];
    /** Raio de arredondamento (m; padrão 0): a superfície fica a essa distância do casco. */
    readonly round?: number;
    /** Onde fica a origem dos pontos (local ao corpo dono, ou de mundo sem dono). */
    readonly center?: readonly number[];
    /** Rotação (quatérnio x, y, z, w; padrão a identidade). */
    readonly rotation?: readonly number[];
}

/**
 * Colisor de casco convexo (spec 046, R2): a forma é o casco convexo dos pontos dados, calculado aqui, na criação —
 * os vértices, as faces com o contorno e as arestas. Não tem buffer próprio: o `CollisionScene` copia o casco para a
 * arena de cascos e a forma para a lista das formas que não têm pool de tipo (por evento).
 *
 * @throws RangeError com menos de quatro pontos, com os pontos num plano, ou com um casco de mais de
 *   `HULL_MAX_VERTICES` vértices ou `HULL_MAX_FACES` faces (simplifique a nuvem de pontos).
 */
export class ConvexCollider extends Collider<ConvexColliderData> {
    /** O registro do colisor (identifica as entidades com casco; a GPU recebe a forma pelo `CollisionScene`). */
    static readonly schema = new StructSchema('ConvexCollider', {
        dims: FieldType.vec4f,
        center: FieldType.vec4f,
        rotation: FieldType.vec4f,
    });

    /** O casco, com os vértices relativos ao centro da caixa dele. */
    readonly hull: ConvexHull;

    constructor(options: ConvexColliderOptions) {
        super();
        const round = options.round ?? 0;
        if (!(round >= 0)) throw new RangeError(`ConvexCollider: round ${round} < 0.`);
        const q = options.rotation ?? [0, 0, 0, 1];
        const length = Math.hypot(q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 0);
        if (!(length > 0)) throw new RangeError('ConvexCollider: rotation nula.');
        const rotation = [0, 1, 2, 3].map((k) => (q[k] ?? 0) / length);
        const raw = convexHull(options.points);
        if (raw.vertices.length > HULL_MAX_VERTICES || raw.faces.length > HULL_MAX_FACES)
            throw new RangeError(
                `ConvexCollider: o casco tem ${raw.vertices.length} vértices e ${raw.faces.length} faces; o teto é `
                    + `${HULL_MAX_VERTICES} e ${HULL_MAX_FACES}. Simplifique a nuvem de pontos.`,
            );
        if (raw.faces.some((f) => f.loop.length > HULL_MAX_LOOP))
            throw new RangeError(
                `ConvexCollider: uma face do casco tem mais de ${HULL_MAX_LOOP} lados.`,
            );
        // O casco em volta do centro da caixa dele: a caixa da forma é a de meias medidas `half`.
        const lo = [0, 1, 2].map((a) => Math.min(...raw.vertices.map((v) => v[a]!)));
        const hi = [0, 1, 2].map((a) => Math.max(...raw.vertices.map((v) => v[a]!)));
        const middle = lo.map((l, a) => 0.5 * (l + hi[a]!)) as [number, number, number];
        this.hull = {
            vertices: raw.vertices.map(
                (v) => [v[0] - middle[0], v[1] - middle[1], v[2] - middle[2]] as const,
            ),
            faces: raw.faces.map((f) => ({
                normal: f.normal,
                offset:
                    f.offset
                    - (f.normal[0] * middle[0] + f.normal[1] * middle[1] + f.normal[2] * middle[2]),
                loop: f.loop,
            })),
            edges: raw.edges,
        };
        // O centro da caixa no referencial de quem carrega a forma: a origem dos pontos mais o meio rodado.
        const [x, y, z, w] = rotation as [number, number, number, number];
        const tx = 2 * (y * middle[2] - z * middle[1]);
        const ty = 2 * (z * middle[0] - x * middle[2]);
        const tz = 2 * (x * middle[1] - y * middle[0]);
        const c = options.center ?? [0, 0, 0];
        this.data = {
            dims: [
                0.5 * (hi[0]! - lo[0]!),
                0.5 * (hi[1]! - lo[1]!),
                0.5 * (hi[2]! - lo[2]!),
                round,
            ],
            center: [
                (c[0] ?? 0) + middle[0] + w * tx + (y * tz - z * ty),
                (c[1] ?? 0) + middle[1] + w * ty + (z * tx - x * tz),
                (c[2] ?? 0) + middle[2] + w * tz + (x * ty - y * tx),
                1,
            ],
            rotation,
        };
    }

    /** Sem buffer próprio: a forma e o casco chegam à GPU pelos descritores do `CollisionScene`. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }
}
