import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Operadores de mapeamento de tons da apresentação. */
export type ToneOperator = 'agx' | 'aces' | 'neutral' | 'linear';

/** Saída da apresentação: a padrão (8 bits por canal, mapeada) ou HDR estendida (telas que suportam). */
export type PresentationOutput = 'sdr' | 'hdr';

/** Opções da apresentação. */
export interface ToneMappingOptions {
    /**
     * Operador: `agx` (default, o do Blender 4 — preserva a matiz em realces saturados), `aces` (ajuste de Hill),
     * `neutral` (Khronos PBR Neutral — identidade até ~0,76) ou `linear` (sem compressão, para depuração).
     */
    readonly operator?: ToneOperator;
    /** Exposição em EV, como numa câmera: 0 = ×1, +1 dobra a luz. Default 0. Com `auto`, não vale. */
    readonly exposure?: number;
    /**
     * Exposição automática (spec 042): o motor mede a luminância média logarítmica da cena a cada quadro e adapta a
     * exposição para levá-la ao cinza médio, de modo contínuo. Default `false`.
     */
    readonly auto?: boolean;
    /** EV somado à exposição medida (com `auto`): +1 deixa a imagem um ponto mais clara. Default 0. */
    readonly compensation?: number;
    /** A faixa da exposição automática em EV, `[mínima, máxima]`. Default `[-20, 20]`. */
    readonly range?: readonly [number, number];
    /** Pontilhamento de ±1 nível de código na saída de 8 bits, contra faixas. Default `true`. */
    readonly dither?: boolean;
    /**
     * `sdr` (default) ou `hdr`: com navegador e tela que suportam, o canvas passa a `rgba16float` com mapeamento de
     * tons estendido e os valores acima do branco de referência chegam à tela (a exposição vale; o operador não
     * comprime). Sem suporte, cai em `sdr` e a cena emite `presentationFallback`.
     */
    readonly output?: PresentationOutput;
}

/** Dado da apresentação (domínio). */
export interface ToneMappingData {
    /** Operador de mapeamento de tons. */
    operator: ToneOperator;
    /** Exposição em EV. */
    exposure: number;
    /** Exposição automática. */
    auto: boolean;
    /** EV somado à exposição medida. */
    compensation: number;
    /** A faixa da exposição automática em EV. */
    range: [number, number];
    /** Pontilhamento na saída de 8 bits. */
    dither: boolean;
    /** Saída pedida. */
    output: PresentationOutput;
}

const OPERATORS: readonly ToneOperator[] = ['agx', 'aces', 'neutral', 'linear'];

/** Índice do operador no uniform da apresentação (`PresentationParams.operator`). */
export function operatorIndex(operator: ToneOperator): number {
    return OPERATORS.indexOf(operator);
}

/**
 * Apresentação da cena (Camada 4, spec 011): o último passo do quadro, do HDR linear para a tela — exposição,
 * mapeamento de tons, codificação sRGB e pontilhamento. Um por cena, inserido pelos estágios padrão e exposto em
 * `defaults.presentation`; com `auto`, a exposição é medida e adaptada na GPU (spec 042). O `PostFlow` o lê pelo slot e o aplica no fim da cadeia (com MSAA e sem efeitos, mapeia cada
 * amostra antes da média — bordas de alto contraste suaves). Mudar `data` vale no quadro seguinte, sem recompilar.
 */
export class ToneMapping extends Entity<ToneMappingData> implements Resource {
    /** Identidade da apresentação na cena; o uniform é do `PostFlow` (empacotado de `data`). */
    static readonly schema = new StructSchema('ToneMapping', { _unused: FieldType.u32 });

    state: ResourceState = ResourceState.Uninitialized;

    constructor(options: ToneMappingOptions = {}) {
        super();
        const operator = options.operator ?? 'agx';
        if (!OPERATORS.includes(operator))
            throw new Error(`ToneMapping: operador desconhecido '${operator}'.`);
        const exposure = options.exposure ?? 0;
        if (!Number.isFinite(exposure))
            throw new Error(`ToneMapping: exposição não finita (${exposure}).`);
        const compensation = options.compensation ?? 0;
        if (!Number.isFinite(compensation))
            throw new Error(`ToneMapping: compensação não finita (${compensation}).`);
        const range = options.range ?? [-20, 20];
        if (!(Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[0] <= range[1]))
            throw new Error(`ToneMapping: faixa inválida ([${range[0]}, ${range[1]}]).`);
        this.data = {
            operator,
            exposure,
            auto: options.auto ?? false,
            compensation,
            range: [range[0], range[1]],
            dither: options.dither ?? true,
            output: options.output ?? 'sdr',
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
