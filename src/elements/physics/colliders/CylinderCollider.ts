import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { AxisCollider, axisColliderSchema, type AxisColliderOptions } from './AxisCollider';

/** Colisor de cilindro (spec 046, R2): o cilindro de raio `radius` e meia altura `halfHeight`, com `round` de arredondamento das bordas. O eixo é o y da forma, rodado por `rotation`. */
export class CylinderCollider extends AxisCollider {
    /** StructSchema do pool de CylinderCollider (as medidas, o centro, a rotação). */
    static readonly schema = axisColliderSchema('CylinderCollider');

    constructor(options: AxisColliderOptions = {}) {
        super('CylinderCollider', options, true);
    }

    protected poolSchema(): StructSchema {
        return CylinderCollider.schema;
    }
}
