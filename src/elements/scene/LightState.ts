import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { wordBuffer } from '../gpu/compute/schemas';
import { LIGHT_LIMIT } from './lightLimit';

/** Palavras do cabeçalho da série: o quadro, a contagem, a validade, as visíveis, as mudanças (fina e larga). */
export const LIGHT_STATE_HEADER = 16;
/** Teto da lista das fontes visíveis a raios na série (o do perfil do renderizador fica abaixo dele). */
export const LIGHT_STATE_VISIBLE = 64;
/** Palavras por luz na série: dois retratos de 32 (o da folga fina e o da larga). */
export const LIGHT_STATE_WORDS = 64;
/** Palavras da série do estado das fontes. */
export const LIGHT_STATE_SIZE =
    LIGHT_STATE_HEADER + LIGHT_STATE_VISIBLE + LIGHT_STATE_WORDS * LIGHT_LIMIT.value;

interface LightStateData extends Record<string, unknown> {
    /** Reservado (a contagem das luzes sai do pool, na GPU). */
    count: number;
    /** O teto das fontes visíveis a raios (do perfil do renderizador; no máximo `LIGHT_STATE_VISIBLE`). */
    visible: number;
    _pad0: number;
    _pad1: number;
}

/**
 * O estado das fontes de luz da cena (spec 042, R10): a contagem das luzes, a lista das fontes visíveis a raios e,
 * por luz, o quadro da última mudança — pela folga fina (o que muda a imagem) e pela larga (o que pede resposta de quem
 * acumula devagar). Uma por cena, dos estágios padrão; o `LightStateFlow` a calcula na GPU a cada quadro, antes de
 * quem ilumina. O retrato das luzes do quadro anterior é a série `state` (canal temporal da C2, spec 037). É o único
 * detector de mudança das luzes e a única contagem delas: a iluminação global, a refração e todo sistema com histórico
 * entre quadros leem daqui, em vez de guardar o próprio.
 */
export class LightState extends Entity<LightStateData> implements Resource {
    /** Parâmetros (uniform `LightState`). */
    static readonly schema = new StructSchema('LightState', {
        count: FieldType.u32,
        visible: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
    });

    state: ResourceState = ResourceState.Uninitialized;

    constructor() {
        super();
        this.data = { count: 0, visible: LIGHT_STATE_VISIBLE, _pad0: 0, _pad1: 0 };
    }

    /** O teto das fontes visíveis a raios (inteiro em [0, `LIGHT_STATE_VISIBLE`]). */
    get visibleLimit(): number {
        return this.data.visible;
    }

    set visibleLimit(n: number) {
        if (!Number.isInteger(n) || n < 0 || n > LIGHT_STATE_VISIBLE)
            throw new RangeError(
                `LightState.visibleLimit: ${n} inválido (inteiro em [0, ${LIGHT_STATE_VISIBLE}]).`,
            );
        if (this.data.visible !== n) this.data.visible = n;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'params', role: 'uniform', schema: LightState.schema },
            // A série: a fatia do quadro (escrita) e a do anterior (o retrato com que as luzes são comparadas).
            { ...wordBuffer('state', LIGHT_STATE_SIZE * 4), history: { depth: 2 } },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
