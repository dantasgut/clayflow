import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { Constraint } from '../../physics/constraints/Constraint';
import type { ParticleRef } from '../../physics/constraints/DistanceConstraint';
import { PairParticleSchema, PAIR_BOND_RIGID, PairBondSchema } from './schemas';

/** Valores de um `Bond`. */
export interface BondValues {
    /** As duas partículas (de corpos de pares, `PairBody`). */
    readonly a: ParticleRef;
    readonly b: ParticleRef;
    /** A distância de repouso. */
    readonly restLength: number;
    /** A rigidez do potencial harmônico ½·k·(d − d₀)². Sem uso na ligação rígida. Padrão 0. */
    readonly stiffness?: number;
    /** Rígida: a distância é mantida como restrição (não vibra). Padrão `false`. */
    readonly rigid?: boolean;
}

/** Dado de um `Bond` (layout de `PairBondSchema`; `i`/`j` resolvidos pela C2). */
export interface BondData {
    i: ParticleRef;
    j: ParticleRef;
    rest: number;
    stiffness: number;
    color: number;
    flags: number;
    lambda: number;
}

/** Confere que as partículas de uma ligação são de corpos de pares. */
export function pairRefs(name: string, refs: readonly ParticleRef[]): void {
    for (const ref of refs)
        if (ref.body.particleSchema !== PairParticleSchema)
            throw new Error(`${name}: liga partículas de corpos de pares (PairBody).`);
}

/**
 * Uma ligação de distância avulsa entre duas partículas de pares (spec 047, T088), que podem ser de corpos diferentes
 * (os corpos na cena antes dela): como força (o potencial harmônico) ou rígida. As ligações de dentro de um corpo vão
 * em `PairBody({ bonds })` — só essas derivam exclusões. No pool `PairBond`, com as do corpo.
 */
export class Bond extends Constraint<BondData> {
    constructor(values: BondValues) {
        super();
        pairRefs('Bond', [values.a, values.b]);
        if (!(Number.isFinite(values.restLength) && values.restLength > 0))
            throw new RangeError(`Bond: restLength ${values.restLength} deve ser > 0.`);
        const stiffness = values.stiffness ?? 0;
        if (!(Number.isFinite(stiffness) && stiffness >= 0))
            throw new RangeError(`Bond: stiffness ${stiffness} deve ser ≥ 0.`);
        this.data = {
            i: values.a,
            j: values.b,
            rest: values.restLength,
            stiffness,
            color: 0,
            flags: values.rigid === true ? PAIR_BOND_RIGID.value : 0,
            lambda: 0,
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'constraint',
                role: 'storage-rw',
                schema: PairBondSchema,
                storage: 'pool',
                slotRefs: { i: 'ref:body', j: 'ref:body' },
            },
        ];
    }
}
