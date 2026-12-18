import { Entity } from '../../../scene/contracts/Entity';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { FOG_CELL_FULL } from '../../media/schemas';
import { FogVolume } from '../../media/FogVolume';
import type { GasVolume } from '../gas/GasVolume';
import type { ParticleSystem } from '../ParticleSystem';

/** Uma grandeza que as partículas depositam no volume. */
export type ParticleDepositField = 'density' | 'temperature' | 'color';

/** Opções de um `ParticleDeposit`. */
export interface ParticleDepositOptions {
    /** O sistema cujas partículas vivas depositam. */
    readonly from: ParticleSystem;
    /**
     * Quem recebe: um volume de névoa de densidade por grade (`density: { grid }`) — a grade dele passa a ser as
     * partículas —, ou um volume de gás (spec 047, T060) — as partículas são as fontes dele: a fumaça e o calor que
     * elas soltam entram na simulação.
     */
    readonly to: FogVolume | GasVolume;
    /**
     * As grandezas depositadas. A densidade entra sempre; a temperatura (o atributo `temperature` de cada partícula,
     * ou `temperature` daqui) e a cor (a de cada partícula) pedem a grade do volume com temperatura e cor
     * (`grid.full`). No gás, a temperatura é o calor que a fumaça carrega e a cor não entra. Padrão: só a densidade.
     */
    readonly fields?: readonly ParticleDepositField[];
    /**
     * Quanto cada partícula deposita: densidade relativa × volume (m³) — a integral da densidade do volume sobre a
     * caixa dele é esta quantidade vezes as partículas dentro dela. No gás, o que cada partícula solta por segundo.
     * Padrão 1.
     */
    readonly amount?: number;
    /** A temperatura (K) das partículas de um sistema sem o atributo `temperature`. Padrão 0. */
    readonly temperature?: number;
}

/** Dado de um `ParticleDeposit`. */
export interface ParticleDepositData {
    /** Densidade relativa × volume por partícula. */
    amount: number;
    /** Temperatura (K) das partículas sem o atributo. */
    temperature: number;
}

/**
 * O depósito das partículas num volume (spec 047, US7, R9): a cada quadro, as partículas vivas do sistema `from`
 * escrevem na grade do `FogVolume` `to` a densidade delas (e, se pedidas, a temperatura e a cor médias de cada célula)
 * — o volume passa a ser a fumaça, a poeira ou o fogo que as partículas carregam, desenhado pelo caminho da névoa: com
 * a luz da cena, a sombra e os feixes. A soma é feita na GPU, sem ordem (ponto fixo); a grade é toda reescrita a cada
 * quadro. Com um `GasVolume` de destino (T060), as partículas são as fontes do gás: a cada passo dele, a fumaça e o
 * calor que elas soltam. Uma entidade própria: `world.insert(new ParticleDeposit({ from, to }))`.
 */
export class ParticleDeposit extends Entity<ParticleDepositData> implements Resource {
    state: ResourceState = ResourceState.Uninitialized;
    /** O sistema de origem. */
    readonly from: ParticleSystem;
    /** O volume de destino. */
    readonly to: FogVolume | GasVolume;
    /** As grandezas depositadas além da densidade. */
    readonly temperature: boolean;
    readonly color: boolean;

    constructor(options: ParticleDepositOptions) {
        super();
        this.from = options.from;
        this.to = options.to;
        const fields = options.fields ?? ['density'];
        this.temperature = fields.includes('temperature');
        this.color = fields.includes('color');
        if (options.to instanceof FogVolume) {
            const fog = options.to.data;
            if (fog.grid.length === 0)
                throw new RangeError(
                    'ParticleDeposit: o volume de destino precisa da densidade por grade (density: { grid }).',
                );
            if ((this.temperature || this.color) && fog.gridWords !== FOG_CELL_FULL)
                throw new RangeError(
                    'ParticleDeposit: a temperatura e a cor pedem a grade do volume com elas (grid.full).',
                );
        }
        this.data = { amount: options.amount ?? 1, temperature: options.temperature ?? 0 };
        if (!(Number.isFinite(this.data.amount) && this.data.amount >= 0))
            throw new RangeError(`ParticleDeposit: amount ${this.data.amount} deve ser ≥ 0.`);
    }

    /** Sem dados próprios na GPU: as somas são do estágio do depósito. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
