import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { AxisCollider, axisColliderSchema, type AxisColliderOptions } from './AxisCollider';

/** Colisor de cone (spec 046, R2): o cone de base de raio `radius` em y = −`halfHeight` e vértice em y = +`halfHeight`, com `round` de arredondamento. O eixo é o y da forma, rodado por `rotation`. */
export class ConeCollider extends AxisCollider {
    /** StructSchema do pool de ConeCollider (as medidas, o centro, a rotação). */
    static readonly schema = axisColliderSchema('ConeCollider');

    constructor(options: AxisColliderOptions = {}) {
        super('ConeCollider', options, true);
    }

    protected poolSchema(): StructSchema {
        return ConeCollider.schema;
    }
}
