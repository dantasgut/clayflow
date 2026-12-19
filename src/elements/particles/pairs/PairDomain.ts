import { Entity } from '../../../scene/contracts/Entity';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { wordBuffer } from '../../gpu/compute/schemas';
import { PAIR_SPECIES_LIMIT } from './schemas';
import type { Species } from './Species';

/** Opções de um `PairDomain`. */
export interface PairDomainOptions {
    /** As espécies do domínio (até 16); o índice de cada uma é o lugar dela aqui. */
    readonly species: readonly Species[];
    /** As medidas da caixa. */
    readonly size: readonly [number, number, number];
    /** O centro da caixa. Padrão: a origem. */
    readonly center?: readonly [number, number, number];
    /**
     * Os limites periódicos (spec 047, T079): a partícula que sai por um lado entra pelo outro, e cada par interage
     * pela imagem mais próxima. Um valor para os três eixos ou um por eixo. Padrão `false`: paredes que refletem.
     */
    readonly periodic?: boolean | readonly [boolean, boolean, boolean];
    /** O passo de tempo da integração, nas unidades das espécies e das interações. */
    readonly timeStep: number;
    /** Os passos dados por quadro em que a física avança (o orçamento de passos do quadro). Padrão 1. */
    readonly stepsPerFrame?: number;
    /**
     * A folga da grade de vizinhos: a grade é feita uma vez por quadro com células do maior corte mais a folga, e vale
     * enquanto nenhuma partícula andar mais que meia folga no quadro (medido: `PairFlow`). Padrão: 0,3 × o maior corte.
     */
    readonly skin?: number;
    /** As iterações das ligações rígidas por passo (de 1 a 32; spec 047, T090). Padrão 8. */
    readonly rigidIterations?: number;
}

/** Dado de um `PairDomain`. */
export interface PairDomainData {
    min: number[];
    size: number[];
    periodic: boolean[];
    timeStep: number;
    stepsPerFrame: number;
    /** A folga pedida; negativa: a fração padrão do maior corte. */
    skin: number;
    rigidIterations: number;
}

/**
 * O domínio das partículas que interagem aos pares (spec 047, US5): a caixa, os limites (periódicos ou paredes), o
 * passo de tempo da integração e quantos passos cabem num quadro, e as espécies. Um por cena; os `PairBody` e as
 * `PairInteraction` da cena valem nele. As unidades são as do autor (as reduzidas de Lennard-Jones, ou o SI): o passo,
 * as massas, as energias e as distâncias na mesma.
 */
export class PairDomain extends Entity<PairDomainData> implements Resource {
    static readonly schema = new StructSchema('PairDomain', {});

    state: ResourceState = ResourceState.Uninitialized;
    /** As espécies, na ordem dos índices. */
    readonly species: readonly Species[];

    constructor(options: PairDomainOptions) {
        super();
        if (options.species.length < 1 || options.species.length > PAIR_SPECIES_LIMIT.value)
            throw new RangeError(
                `PairDomain: de 1 a ${PAIR_SPECIES_LIMIT.value} espécies (recebeu ${options.species.length}).`,
            );
        if (new Set(options.species).size !== options.species.length)
            throw new RangeError('PairDomain: espécie repetida na lista.');
        this.species = [...options.species];
        if (!options.size.every((s) => Number.isFinite(s) && s > 0))
            throw new RangeError('PairDomain: as medidas da caixa devem ser > 0.');
        if (!(Number.isFinite(options.timeStep) && options.timeStep > 0))
            throw new RangeError(`PairDomain: timeStep ${options.timeStep} deve ser > 0.`);
        const steps = options.stepsPerFrame ?? 1;
        if (!Number.isInteger(steps) || steps < 1 || steps > 4096)
            throw new RangeError(`PairDomain: stepsPerFrame ${steps} em [1, 4096].`);
        const skin = options.skin ?? -1;
        if (options.skin !== undefined && !(Number.isFinite(skin) && skin > 0))
            throw new RangeError(`PairDomain: skin ${skin} deve ser > 0.`);
        const iterations = options.rigidIterations ?? 8;
        if (!Number.isInteger(iterations) || iterations < 1 || iterations > 32)
            throw new RangeError(`PairDomain: rigidIterations ${iterations} em [1, 32].`);
        const center = options.center ?? [0, 0, 0];
        const periodic = options.periodic ?? false;
        this.data = {
            min: [0, 1, 2].map((k) => center[k]! - options.size[k]! / 2),
            size: [...options.size],
            periodic:
                typeof periodic === 'boolean' ? [periodic, periodic, periodic] : [...periodic],
            timeStep: options.timeStep,
            stepsPerFrame: steps,
            skin,
            rigidIterations: iterations,
        };
    }

    /** O passo estável das ligações dos corpos do domínio (`Infinity` sem ligação que vibra; spec 047, T082). */
    bondStableStep = Infinity;

    /** Um corpo do domínio avisa o passo estável das ligações dele (na criação). */
    limitStep(step: number): void {
        this.bondStableStep = Math.min(this.bondStableStep, step);
    }

    /** O índice de uma espécie no domínio. @throws RangeError se ela não é do domínio. */
    indexOf(species: Species): number {
        const index = this.species.indexOf(species);
        if (index < 0) throw new RangeError('PairDomain: a espécie não é deste domínio.');
        return index;
    }

    /** As medidas do último quadro (os passos dados, o maior deslocamento desde a grade), escritas pelo `PairFlow`. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [wordBuffer('stats', 16)];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
