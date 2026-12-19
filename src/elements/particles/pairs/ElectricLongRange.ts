import { Entity } from '../../../scene/contracts/Entity';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { COULOMB } from './pairTable';

/** Valores de um `ElectricLongRange`. */
export interface ElectricLongRangeValues {
    /** A constante de Coulomb nas unidades do domínio. Padrão: a do SI. */
    readonly constant?: number;
    /**
     * O ângulo de abertura da soma por árvore: um grupo de cargas vale pelos momentos dele quando o lado da caixa do
     * grupo, sobre a distância até ele, não passa disto. Menor: mais exato e mais caro. Padrão 0,5.
     */
    readonly openingAngle?: number;
    /** Os nós da árvore visitados por partícula em cada descida (uma por imagem da caixa) no máximo. Padrão 4096. */
    readonly budget?: number;
}

/** Dado de um `ElectricLongRange`. */
export interface ElectricLongRangeData {
    constant: number;
    openingAngle: number;
    budget: number;
}

/**
 * A força elétrica de longo alcance entre as partículas de pares (spec 047, T093): com ele na cena, todas as cargas do
 * domínio interagem pela lei de Coulomb sem corte, somadas por árvore — a árvore de volumes do motor sobre as
 * partículas, cada nó com a carga total, o dipolo e o quadrupolo do grupo; o grupo distante vale pelos momentos, o
 * próximo é aberto até as partículas. O erro é controlado pelo ângulo de abertura (medido contra a soma direta no
 * guia). As partículas ligadas (as exclusões) ficam de fora. No domínio periódico entram as imagens vizinhas (uma
 * caixa para cada lado nos eixos periódicos). Um por cena; não some com uma `PairInteraction` `'coulomb'` entre as
 * mesmas espécies (a de curto alcance contaria a força duas vezes).
 */
export class ElectricLongRange extends Entity<ElectricLongRangeData> implements Resource {
    static readonly schema = new StructSchema('ElectricLongRange', {});

    state: ResourceState = ResourceState.Uninitialized;

    constructor(values: ElectricLongRangeValues = {}) {
        super();
        this.data = {
            constant: values.constant ?? COULOMB,
            openingAngle: values.openingAngle ?? 0.5,
            budget: values.budget ?? 4096,
        };
        const d = this.rawData;
        if (!Number.isFinite(d.constant))
            throw new RangeError('ElectricLongRange: constant deve ser finita.');
        if (!(Number.isFinite(d.openingAngle) && d.openingAngle >= 0 && d.openingAngle <= 1))
            throw new RangeError(
                `ElectricLongRange: openingAngle ${d.openingAngle} deve estar em [0, 1].`,
            );
        if (!(Number.isInteger(d.budget) && d.budget > 0))
            throw new RangeError(`ElectricLongRange: budget ${d.budget} deve ser um inteiro > 0.`);
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
