import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { Constraint } from '../../physics/constraints/Constraint';
import type { ParticleRef } from '../../physics/constraints/DistanceConstraint';
import { pairRefs } from './Bond';
import { PairTorsionSchema } from './schemas';

/** Valores de uma `Torsion`. */
export interface TorsionValues {
    /** As quatro partículas em cadeia: o ângulo é em torno de `b–c`. */
    readonly a: ParticleRef;
    readonly b: ParticleRef;
    readonly c: ParticleRef;
    readonly d: ParticleRef;
    /** A fase φ₀ (rad). Padrão 0. */
    readonly phase?: number;
    /** A rigidez k do potencial periódico k·(1 + cos(n·φ − φ₀)). */
    readonly stiffness: number;
    /** A multiplicidade n (inteiro ≥ 1). Padrão 1. */
    readonly multiplicity?: number;
}

/** Dado de uma `Torsion` (layout de `PairTorsionSchema`). */
export interface TorsionData {
    i: ParticleRef;
    j: ParticleRef;
    k: ParticleRef;
    l: ParticleRef;
    phase: number;
    stiffness: number;
    multiplicity: number;
}

/**
 * Uma ligação de torção avulsa entre quatro partículas de pares (spec 047, T088): o potencial periódico no ângulo
 * entre os planos `a–b–c` e `b–c–d`. As de dentro de um corpo vão em `PairBody({ torsions })`. No pool `PairTorsion`.
 */
export class Torsion extends Constraint<TorsionData> {
    constructor(values: TorsionValues) {
        super();
        pairRefs('Torsion', [values.a, values.b, values.c, values.d]);
        const multiplicity = values.multiplicity ?? 1;
        if (!(Number.isInteger(multiplicity) && multiplicity >= 1))
            throw new RangeError(`Torsion: multiplicity ${multiplicity} deve ser um inteiro ≥ 1.`);
        if (!Number.isFinite(values.stiffness))
            throw new RangeError('Torsion: stiffness deve ser finita.');
        this.data = {
            i: values.a,
            j: values.b,
            k: values.c,
            l: values.d,
            phase: values.phase ?? 0,
            stiffness: values.stiffness,
            multiplicity,
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'constraint',
                role: 'storage-ro',
                schema: PairTorsionSchema,
                storage: 'pool',
                slotRefs: { i: 'ref:body', j: 'ref:body', k: 'ref:body', l: 'ref:body' },
            },
        ];
    }
}
