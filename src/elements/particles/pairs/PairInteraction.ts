import { Entity } from '../../../scene/contracts/Entity';
import type { ExtensionCodeOptions } from '../../../scene/contracts/ExtensionFunction';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { PairForceFunction } from './PairForceFunction';
import { COULOMB, type PairTerm } from './pairTable';
import type { Species } from './Species';

/** Opções de uma `PairInteraction`: as duas espécies, o corte e a interação — uma pronta ou a função do autor. */
export type PairInteractionOptions = {
    readonly a: Species;
    readonly b: Species;
    /** A distância além da qual o par não interage. */
    readonly cutoff: number;
} & (
    | {
          /** Lennard-Jones: U = 4ε((σ/r)¹² − (σ/r)⁶), deslocada para zero no corte. */
          readonly kind: 'lennardJones';
          readonly epsilon: number;
          readonly sigma: number;
      }
    | {
          /** A força elétrica de curto alcance entre as cargas das espécies; `constant`: a de Coulomb (a do SI por padrão). */
          readonly kind: 'coulomb';
          readonly constant?: number;
      }
    | {
          /** A troca de calor entre vizinhos (spec 047, T083): a temperatura de cada um anda para a do outro. */
          readonly kind: 'heat';
          /** A condutância (1/tempo) no contato; cai a zero no corte. */
          readonly conductance: number;
      }
    | {
          /** A interação escrita pelo autor (o ponto `pair_force`). */
          readonly function: ExtensionCodeOptions;
      }
);

/**
 * Uma interação entre duas espécies (spec 047, US5): vale para todo par de partículas dessas espécies a menos do corte,
 * no `PairDomain` da cena. Pronta — Lennard-Jones, a força elétrica de curto alcance, a troca de calor — ou escrita pelo
 * autor (`function`: o código do ponto `pair_force`). Várias interações no mesmo par somam-se. Uma entidade própria:
 * `world.insert(new PairInteraction({ a, b, kind: 'lennardJones', epsilon, sigma, cutoff }))`.
 */
export class PairInteraction extends Entity<{ revision: number }> implements Resource {
    static readonly schema = new StructSchema('PairInteraction', {});

    state: ResourceState = ResourceState.Uninitialized;
    readonly a: Species;
    readonly b: Species;
    readonly cutoff: number;
    /** A função do autor, ou `undefined` nas prontas. */
    readonly fn: PairForceFunction | undefined;
    private readonly options: PairInteractionOptions;

    constructor(options: PairInteractionOptions) {
        super();
        if (!(Number.isFinite(options.cutoff) && options.cutoff > 0))
            throw new RangeError(`PairInteraction: cutoff ${options.cutoff} deve ser > 0.`);
        if ('kind' in options && options.kind === 'lennardJones') {
            if (!(options.epsilon >= 0) || !(options.sigma > 0))
                throw new RangeError('PairInteraction: epsilon ≥ 0 e sigma > 0.');
        }
        if ('kind' in options && options.kind === 'heat' && !(options.conductance >= 0))
            throw new RangeError('PairInteraction: conductance ≥ 0.');
        this.a = options.a;
        this.b = options.b;
        this.cutoff = options.cutoff;
        this.options = options;
        this.data = { revision: 0 };
        if ('function' in options) {
            this.fn = new PairForceFunction(options.function);
            this.add(this.fn);
        } else {
            this.fn = undefined;
        }
    }

    /** A interação como a tabela de pares a recebe; `key`: a chave do par (para a função do autor). */
    term(key: number): PairTerm {
        const o = this.options;
        const base = { a: o.a, b: o.b, cutoff: o.cutoff };
        if ('function' in o) return { ...base, kind: 'custom', key };
        if (o.kind === 'lennardJones')
            return { ...base, kind: 'lennardJones', epsilon: o.epsilon, sigma: o.sigma };
        if (o.kind === 'coulomb')
            return { ...base, kind: 'coulomb', constant: o.constant ?? COULOMB };
        return { ...base, kind: 'heat', conductance: o.conductance };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
