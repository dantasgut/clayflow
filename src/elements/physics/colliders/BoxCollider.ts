import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Collider } from './Collider';

/** Dado de um `BoxCollider` (layout de `BoxCollider.schema`). */
export interface BoxColliderData {
    /** Meia-extensão por eixo (x, y, z) e, em `w`, o raio de arredondamento (P8; 0 = cantos vivos). */
    halfExtents: number[];
    /** Centro (local ao corpo dono, ou de mundo sem dono). */
    center: number[];
}

/**
 * Colisor de caixa: as meias medidas e o centro. Com `radius`, a caixa arredondada — a superfície a `radius` da caixa de
 * meias medidas `halfExtents`: uma caixa de cantos redondos, ou uma cápsula com as meias medidas `[0, h, 0]` (o eixo em
 * y, de meia altura `h`, e o raio).
 */
export class BoxCollider extends Collider<BoxColliderData> {
    /** StructSchema do BoxCollider (halfExtents + center, 32 bytes). */
    static readonly schema = new StructSchema(
        'BoxCollider',
        {
            halfExtents: FieldType.vec4f,
            center: FieldType.vec4f,
            // O centro em duas partes (spec 044): no collider de um corpo, o deslocamento dele (bloco 0); no estático,
            // a posição no mundo, dividida no empacotamento.
            block: FieldType.vec4i,
        },
        { blocks: { center: 'block' } },
    );

    constructor(values: Partial<BoxColliderData> & { readonly radius?: number } = {}) {
        super();
        const half = values.halfExtents ?? [0.5, 0.5, 0.5, 0];
        if (values.radius !== undefined && !(values.radius >= 0))
            throw new RangeError(`BoxCollider: radius ${values.radius} < 0.`);
        this.data = {
            halfExtents: [half[0] ?? 0, half[1] ?? 0, half[2] ?? 0, values.radius ?? half[3] ?? 0],
            center: values.center ?? [0, 0, 0, 1],
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'collider', role: 'storage-ro', schema: BoxCollider.schema, storage: 'pool' },
        ];
    }
}
