import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Collider } from './Collider';

/** Dado de um colisor de eixo (cápsula, cilindro, cone): o layout de `axisColliderSchema`. */
export interface AxisColliderData {
    /** A meia altura (x), o raio (y) e, em `w`, o raio de arredondamento. */
    dims: number[];
    /** Centro (local ao corpo dono, ou de mundo sem dono). */
    center: number[];
    /** Rotação (quatérnio x, y, z, w) no corpo dono, ou no mundo sem dono: o eixo da forma é o y rodado. */
    rotation: number[];
}

/** Opções de um colisor de eixo. */
export interface AxisColliderOptions {
    /** Meia altura do eixo (m; padrão 0,5). Na cápsula, a do segmento — as pontas redondas vão além. */
    readonly halfHeight?: number;
    /** Raio (m; padrão 0,25). No cone, o da base. */
    readonly radius?: number;
    /** Raio de arredondamento (m; padrão 0): a superfície fica a essa distância da forma de cantos vivos. */
    readonly round?: number;
    /** Centro (local ao corpo dono, ou de mundo sem dono). */
    readonly center?: readonly number[];
    /** Rotação (quatérnio x, y, z, w; padrão a identidade: o eixo em y). */
    readonly rotation?: readonly number[];
}

/**
 * O esquema de um colisor de eixo (40 bytes úteis; o mesmo layout na cápsula, no cilindro e no cone, um pool por
 * tipo): as medidas, o centro em duas partes (spec 044) e a rotação.
 */
export function axisColliderSchema(name: string): StructSchema {
    return new StructSchema(
        name,
        {
            dims: FieldType.vec4f,
            center: FieldType.vec4f,
            rotation: FieldType.vec4f,
            // O centro em duas partes (spec 044): no collider de um corpo, o deslocamento dele (bloco 0); no estático,
            // a posição no mundo, dividida no empacotamento.
            block: FieldType.vec4i,
        },
        { blocks: { center: 'block' } },
    );
}

/**
 * Base dos colisores de eixo (spec 046, R2): a cápsula, o cilindro e o cone, de eixo y no referencial da forma. A
 * geometria (distância, suporte, caixa) é a de `collision_shapes.wgsl`.
 */
export abstract class AxisCollider extends Collider<AxisColliderData> {
    protected constructor(kind: string, options: AxisColliderOptions, rounded: boolean) {
        super();
        const halfHeight = options.halfHeight ?? 0.5;
        const radius = options.radius ?? 0.25;
        const round = options.round ?? 0;
        if (!(halfHeight >= 0)) throw new RangeError(`${kind}: halfHeight ${halfHeight} < 0.`);
        if (!(radius > 0)) throw new RangeError(`${kind}: radius ${radius} deve ser positivo.`);
        if (!(round >= 0)) throw new RangeError(`${kind}: round ${round} < 0.`);
        if (!rounded && round !== 0)
            throw new RangeError(`${kind}: a forma já é redonda (o raio); round não se aplica.`);
        const q = options.rotation ?? [0, 0, 0, 1];
        const length = Math.hypot(q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 0);
        if (!(length > 0)) throw new RangeError(`${kind}: rotation nula.`);
        const c = options.center ?? [0, 0, 0];
        this.data = {
            dims: [halfHeight, radius, 0, round],
            center: [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, 1],
            rotation: [
                (q[0] ?? 0) / length,
                (q[1] ?? 0) / length,
                (q[2] ?? 0) / length,
                (q[3] ?? 0) / length,
            ],
        };
    }

    /** O esquema do pool do tipo. */
    protected abstract poolSchema(): StructSchema;

    getDescriptors(): readonly GPUDescriptor[] {
        return [{ id: 'collider', role: 'storage-ro', schema: this.poolSchema(), storage: 'pool' }];
    }
}
