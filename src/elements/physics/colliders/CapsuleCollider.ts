import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { AxisCollider, axisColliderSchema, type AxisColliderOptions } from './AxisCollider';

/** Colisor de cápsula (spec 046, R2): a esfera de raio `radius` varrida no segmento de meia altura `halfHeight` do eixo. O eixo é o y da forma, rodado por `rotation`. */
export class CapsuleCollider extends AxisCollider {
    /** StructSchema do pool de CapsuleCollider (as medidas, o centro, a rotação). */
    static readonly schema = axisColliderSchema('CapsuleCollider');

    constructor(options: AxisColliderOptions = {}) {
        super('CapsuleCollider', options, false);
    }

    protected poolSchema(): StructSchema {
        return CapsuleCollider.schema;
    }
}
