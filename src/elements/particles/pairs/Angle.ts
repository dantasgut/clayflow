import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { Constraint } from '../../physics/constraints/Constraint';
import type { ParticleRef } from '../../physics/constraints/DistanceConstraint';
import { pairRefs } from './Bond';
import { PairAngleSchema } from './schemas';

/** Valores de um `Angle`. */
export interface AngleValues {
    /** As pontas (`a`, `c`) e o vértice (`b`). */
    readonly a: ParticleRef;
    readonly b: ParticleRef;
    readonly c: ParticleRef;
    /** O ângulo de repouso (rad). */
    readonly restAngle: number;
    /** A rigidez de ½·k·(θ − θ₀)². */
    readonly stiffness: number;
}

/** Dado de um `Angle` (layout de `PairAngleSchema`). */
export interface AngleData {
    i: ParticleRef;
    j: ParticleRef;
    k: ParticleRef;
    rest: number;
    stiffness: number;
}

/**
 * Uma ligação de ângulo avulsa entre três partículas de pares (spec 047, T088): o potencial harmônico no ângulo do
 * vértice `b`. As de dentro de um corpo vão em `PairBody({ angles })`. No pool `PairAngle`.
 */
export class Angle extends Constraint<AngleData> {
    constructor(values: AngleValues) {
        super();
        pairRefs('Angle', [values.a, values.b, values.c]);
        if (
            !(
                Number.isFinite(values.restAngle)
                && values.restAngle > 0
                && values.restAngle <= Math.PI
            )
        )
            throw new RangeError(`Angle: restAngle ${values.restAngle} deve estar em (0, π].`);
        if (!(Number.isFinite(values.stiffness) && values.stiffness >= 0))
            throw new RangeError(`Angle: stiffness ${values.stiffness} deve ser ≥ 0.`);
        this.data = {
            i: values.a,
            j: values.b,
            k: values.c,
            rest: values.restAngle,
            stiffness: values.stiffness,
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'constraint',
                role: 'storage-ro',
                schema: PairAngleSchema,
                storage: 'pool',
                slotRefs: { i: 'ref:body', j: 'ref:body', k: 'ref:body' },
            },
        ];
    }
}
