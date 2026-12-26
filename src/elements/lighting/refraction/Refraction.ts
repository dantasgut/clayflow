import { declareViewScope } from '../../../scene/flows/frameAccess';
import { Entity } from '../../../scene/contracts/Entity';
import {
    TRANSPORT_BUDGET,
    validateTransport,
    type TransportBudget,
} from '../../scene/transportBudget';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import { viewScoped, type GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';

/**
 * Meios na pilha de um caminho (spec 034, R1): fixo no WGSL; um meio além disso conta a energia do caminho como no
 * limite de interfaces.
 */
export const REFRACTION_MAX_MEDIA = sharedConstant('REFRACTION_MAX_MEDIA', 4, 'u32');
/** Interfaces por caminho, padrão e teto (spec 034, R1). */
export const REFRACTION_DEFAULT_INTERFACES = 16;
export const REFRACTION_MAX_INTERFACES = 32;
/**
 * Estado do quadro (`frame`, rgba32uint, uma linha): os meios em que a câmera está (dois texels por meio, os
 * `REFRACTION_MAX_MEDIA` primeiros) e, no texel `REFRACTION_FRAME_COUNT`, a contagem da fila (x), a dos representantes
 * (y), se as folhas de água ampla saíram da fila (z) e quantos representantes delas há (w).
 */
export const REFRACTION_FRAME_COUNT = sharedConstant('REFRACTION_FRAME_COUNT', 8, 'u32');
/**
 * O texel do estado do quadro com a marca de que o traçado gravou os meios da câmera (x = 1) e quantos são (y): a fila
 * do quadro seguinte decide por ele se a folha de água ampla vai pela óptica de orçamento fixo (spec 050).
 */
export const REFRACTION_FRAME_CAMERA = sharedConstant('REFRACTION_FRAME_CAMERA', 9, 'u32');

/**
 * Formato do pedido por pixel: x a distância da câmera à primeira superfície (bits de f32), y as marcas e, nos pedidos
 * de reflexo (`REFRACTION_REQUEST_REFLECT`), z a direção refletida e w a normal geométrica da superfície, cada uma em
 * coordenadas octaédricas de 16 + 16 bits.
 */
export const REFRACTION_REQUEST_FORMAT: GPUTextureFormat = 'rgba32uint';
/** Marcas do pedido (palavra y): há pedido; a primeira interface é uma face de trás (a câmera dentro do meio). */
export const REFRACTION_REQUEST_VALID = sharedConstant('REFRACTION_REQUEST_VALID', 1, 'u32');
export const REFRACTION_REQUEST_BACK_FACE = sharedConstant(
    'REFRACTION_REQUEST_BACK_FACE',
    2,
    'u32',
);
/**
 * Marca do pedido de reflexo (spec 011, T114): a primeira superfície do pixel é opaca com um lobo especular liso — o
 * caminho parte dela na direção refletida, e a radiância traçada soma-se à cor do desenho pelo peso do lobo
 * (`reflectance`) em vez de substituí-la.
 */
export const REFRACTION_REQUEST_REFLECT = sharedConstant('REFRACTION_REQUEST_REFLECT', 4, 'u32');
/**
 * Marca do pedido da folha de água ampla vista de cima (spec 050): a primeira interface do pixel é a face da frente
 * de uma malha cuja função `material` declara `straightLight` (o mar, o rio, o lago). Com a câmera fora de todo meio,
 * o pixel não entra na fila de caminhos: a óptica de orçamento fixo o traça (`refraction_sheet.wgsl`) — uma interface,
 * um raio refletido e um refratado.
 */
export const REFRACTION_REQUEST_SHEET = sharedConstant('REFRACTION_REQUEST_SHEET', 8, 'u32');

/**
 * A marca a mais do pedido de refração pela face da frente de uma malha com a função `material` `fn`: a da folha de
 * água ampla (a função que declara `straightLight`), que o estágio da refração traça pela óptica de orçamento fixo; 0
 * nas outras. O desenho a passa ao pipeline do pedido sem saber o que ela é.
 */
export function refractionFrontMark(fn: { readonly straightLight?: unknown }): number {
    return fn.straightLight === undefined ? 0 : REFRACTION_REQUEST_SHEET.value;
}
/**
 * Formato do peso do reflexo traçado (`reflectance`): rgb o que os lobos lisos do fechamento devolvem a quem vê por
 * unidade de radiância que chega pela direção refletida, com a névoa até o ponto.
 */
export const REFRACTION_REFLECTANCE_FORMAT: GPUTextureFormat = 'rgba16float';
/** Formato da radiância traçada (a transmitida mais a refletida na primeira interface; no alfa, a energia truncada). */
export const REFRACTION_RADIANCE_FORMAT: GPUTextureFormat = 'rgba16float';
/**
 * Formato do ponto que o pixel mostra (`hit`): xyz o ponto de mundo em que termina o caminho que mais contribui para a
 * cor (o transmitido ou o refletido), w o registro `Renderable` do objeto atingido em bits (`NONE`: o céu, a um
 * milhão de unidades na direção do raio, ou um objeto sem registro). Quem quiser saber como esse conteúdo se move
 * (vetores de movimento do antisserrilhado temporal) o lê; o traçado não sabe de movimento.
 */
export const REFRACTION_HIT_FORMAT: GPUTextureFormat = 'rgba32float';
/**
 * Formato do último traçado de cada pixel (`trace`, série temporal): xyz o ponto em que terminou o caminho que mais
 * contribui para a cor (bits de f32) e w a etiqueta — o registro do objeto atingido nos 20 bits de baixo (`NONE` e os
 * acima: 0xFFFFF), o deslocamento da amostra dentro do pixel no traçado (em pixels, [−½, ½] em 31 passos) em x nos
 * bits 20–24 e em y nos 25–29, no bit 30 se o ponto discordava dos traçados anteriores em volta e o bit 31 marcando o
 * texel traçado.
 */
export const REFRACTION_TRACE_FORMAT: GPUTextureFormat = 'rgba32uint';

/**
 * Formato do albedo do ponto que o pixel mostra (`albedo`): a refletância (`closure_albedo`) da superfície em que termina
 * o caminho que mais contribui para a cor; 1 no céu e sem superfície — o guia de textura do filtro do sinal traçado
 * (casas de albedo diferente não se misturam). No alfa, 1 se algum caminho do pixel tocou uma instância que se moveu.
 */
export const REFRACTION_ALBEDO_FORMAT: GPUTextureFormat = 'rgba16float';
/**
 * Formato da marca de movimento do quadro anterior (`gradient`, por pixel): x a parte da luz do pixel que veio por
 * caminhos que tocaram algo em movimento (a do alfa de `albedo`, copiada antes do traçado a reescrever).
 */
export const REFRACTION_GRADIENT_FORMAT: GPUTextureFormat = 'rgba16float';
/** Formato da fila de pixels: o índice linear do pixel (`x + y · largura`), um por texel. */
export const REFRACTION_QUEUE_FORMAT: GPUTextureFormat = 'r32uint';

/** Valores de um `Refraction`. */
export interface RefractionValues {
    /** Liga a refração traçada. Default `true`. */
    readonly enabled?: boolean;
    /**
     * Interfaces cruzadas por caminho, em 1–32. Default 16. No limite a energia restante conta como absorvida (a
     * luminância dela vai para o alfa de `radiance`, por pixel).
     */
    readonly maxInterfaces?: number;
    /**
     * Liga o reflexo traçado dos opacos lisos (o metal polido, o verniz, o plástico brilhante). Default `true`; só há
     * traçado numa cena com a estrutura de raios (`RayScene`).
     */
    readonly reflection?: boolean;
}

/** Dado de um `Refraction` (layout de `Refraction.schema`). */
export interface RefractionData {
    /** 1 ligada, 0 desligada. */
    enabled: number;
    /** Interfaces por caminho. */
    max_interfaces: number;
    /** Slots usados do pool de luzes (escrito pelo estágio). */
    light_count: number;
    /** 1: metade dos blocos 2×2 traçada por quadro, em xadrez (spec 039, Opção B2); 0: todos. */
    checkerboard: number;
    /** 1: o reflexo dos opacos lisos é traçado; 0: vem da luz indireta da cena. */
    reflection: number;
    /** Os orçamentos do transporte (do `Renderer`; spec 042, T068): constantes de preparação dos kernels da cadeia. */
    path_slots: number;
    scatter_steps: number;
    exact_lights: number;
    light_candidates: number;
}

/**
 * Valida os valores de autoria.
 * @throws RangeError fora dos intervalos documentados.
 */
function validate(d: RefractionData): void {
    const n = d.max_interfaces;
    if (!Number.isInteger(n) || n < 1 || n > REFRACTION_MAX_INTERFACES)
        throw new RangeError(
            `Refraction: maxInterfaces ${n} fora de 1–${REFRACTION_MAX_INTERFACES}.`,
        );
}

/**
 * Refração traçada (Camada 3, spec 034, R1): o que se vê através de vidro, água e de todo transmissivo, por raios na
 * estrutura de raios (`RayScene`), sem cópia da tela. Depois dos opacos, o desenho dos transmissivos (as duas faces, com
 * profundidade própria em `requestDepth`, à frente dos opacos) marca os pixels cuja primeira superfície é uma interface
 * (`request`: a distância e as marcas); a fila compacta esses pixels (`queue`, com a contagem e os argumentos do
 * despacho indireto em `queueCount`); o estágio da refração refaz o raio da câmera de cada um (o mesmo deslocamento da
 * amostra) e traça o caminho — Fresnel exato, reflexão interna total, GGX pela distribuição visível de normais, pilha
 * de até `REFRACTION_MAX_MEDIA` meios, absorção de Beer–Lambert e dispersão por canal — escrevendo a radiância (a
 * transmitida mais a refletida na primeira interface, em `radiance`), lida pela composição no próprio pixel, e o ponto
 * que o pixel mostra (`hit`). Quem recomeça históricos (o filtro do sinal traçado, a máscara reativa) aloca o gradiente
 * temporal (`gradient`: a mudança da cena por bloco, pelas marcas de movimento que o traçado deixa no alfa de
 * `albedo`), e o estágio passa a medi-lo.
 * O raster só escolhe os pixels: o valor traçado é o do raio do pixel, também na borda. Os alvos têm o tamanho do
 * canvas e são alocados sob demanda, por
 * quem desenha um transmissivo ou por quem os lê. Desligada, os transmissivos usam só a reflexão traçada e a opacidade.
 * O mesmo traçado serve ao reflexo dos opacos lisos (`reflection`, spec 011, T114): o desenho marca os pixels deles com
 * `REFRACTION_REQUEST_REFLECT`, a direção refletida e o peso do lobo (`reflectance`); o caminho parte da superfície e a
 * composição soma a radiância dele à cor do desenho.
 * Um por cena; mudar valores vale no quadro seguinte, sem recompilar.
 */
/** Um alvo temporário (spec 043): o conteúdo não passa do quadro — divide a memória pela ordem do quadro. */
function transient(d: GPUDescriptor): GPUDescriptor {
    return { ...d, textureShape: { ...d.textureShape!, transient: true } };
}

export class Refraction extends Entity<RefractionData> implements Resource {
    /** Parâmetros (uniform `Refraction`). */
    static readonly schema = new StructSchema(
        'Refraction',
        {
            enabled: FieldType.u32,
            max_interfaces: FieldType.u32,
            light_count: FieldType.u32,
            checkerboard: FieldType.u32,
            reflection: FieldType.u32,
            path_slots: FieldType.u32,
            scatter_steps: FieldType.u32,
            exact_lights: FieldType.u32,
            light_candidates: FieldType.u32,
        },
        { addressSpace: 'uniform' },
    );

    static {
        // O que desta classe é de cada vista do quadro (spec 044, US6).
        declareViewScope(Refraction.schema.name);
    }

    state: ResourceState = ResourceState.Uninitialized;

    constructor(values: RefractionValues = {}) {
        super();
        const data = {
            enabled: values.enabled === false ? 0 : 1,
            max_interfaces: values.maxInterfaces ?? REFRACTION_DEFAULT_INTERFACES,
            light_count: 0,
            checkerboard: 0,
            reflection: values.reflection === false ? 0 : 1,
            path_slots: TRANSPORT_BUDGET.pathSlots,
            scatter_steps: TRANSPORT_BUDGET.scatterSteps,
            exact_lights: TRANSPORT_BUDGET.exactLights,
            light_candidates: TRANSPORT_BUDGET.lightCandidates,
        };
        validate(data);
        this.data = data;
    }

    /** Liga ou desliga a refração traçada. */
    get enabled(): boolean {
        return this.data.enabled === 1;
    }

    set enabled(on: boolean) {
        this.data.enabled = on ? 1 : 0;
    }

    /**
     * O reflexo traçado dos opacos lisos (spec 011, T114): com a estrutura de raios na cena, o pixel de um opaco com um
     * lobo especular liso (rugosidade abaixo de 0,2: o metal polido, o verniz, o plástico brilhante) pede um raio na
     * direção refletida, e o que ele acha soma-se à cor do desenho no lugar da luz indireta da cena naquele lobo.
     */
    get reflection(): boolean {
        return this.data.reflection === 1;
    }

    set reflection(on: boolean) {
        this.data.reflection = on ? 1 : 0;
    }

    /**
     * Os orçamentos do transporte do `Renderer` (spec 042, T068): as vagas por pixel, os pontos de espalhamento por
     * trecho, as luzes somadas sem escolha e as candidatas. Só escreve o que muda; o estágio prepara de novo os kernels
     * da cadeia.
     * @throws RangeError com um valor fora do intervalo (os anteriores ficam).
     */
    fromRenderer(budget: TransportBudget): void {
        validateTransport(budget);
        const d = this.rawData;
        if (d.path_slots !== budget.pathSlots) this.data.path_slots = budget.pathSlots;
        if (d.scatter_steps !== budget.scatterSteps) this.data.scatter_steps = budget.scatterSteps;
        if (d.exact_lights !== budget.exactLights) this.data.exact_lights = budget.exactLights;
        if (d.light_candidates !== budget.lightCandidates)
            this.data.light_candidates = budget.lightCandidates;
    }

    /** Interfaces por caminho, em 1–32. */
    get maxInterfaces(): number {
        return this.data.max_interfaces;
    }

    /** @throws RangeError fora de 1–32 (o valor anterior fica). */
    set maxInterfaces(n: number) {
        validate({ ...this.rawData, max_interfaces: n });
        this.data.max_interfaces = n;
    }

    /**
     * Metade dos blocos 2×2 traçada por quadro, em xadrez (spec 039, Opção B2): com a imagem parada cada pixel recebe o
     * valor exato a cada 8 quadros (o filtro temporal guarda o histórico); em movimento, o bloco não traçado é
     * reconstruído dos vizinhos traçados.
     */
    get checkerboard(): boolean {
        return this.data.checkerboard === 1;
    }

    set checkerboard(on: boolean) {
        this.data.checkerboard = on ? 1 : 0;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        const target = (
            id: string,
            format: GPUTextureFormat,
            canvasDivisor = 1,
        ): GPUDescriptor => ({
            id,
            role: 'storage-texture',
            allocation: 'onDemand',
            textureShape: {
                format,
                sizeFromCanvas: true,
                access: 'write-only',
                ...(canvasDivisor === 1 ? {} : { canvasDivisor }),
            },
        });
        // Tudo da refração é de cada vista (spec 044, US6): os alvos por pixel, as séries, a fila e as contagens.
        return viewScoped([
            { id: 'params', role: 'uniform', schema: Refraction.schema },
            // Pedido por pixel (alvo de render do desenho dos transmissivos, sem amostras): x a distância da câmera à
            // primeira interface (bits de f32), y as marcas; e a profundidade própria desse desenho.
            {
                id: 'request',
                role: 'texture',
                allocation: 'onDemand',
                textureShape: { format: REFRACTION_REQUEST_FORMAT, sizeFromCanvas: true },
            },
            {
                id: 'requestDepth',
                role: 'texture',
                allocation: 'onDemand',
                textureShape: { format: 'depth32float', sizeFromCanvas: true },
            },
            // O peso do reflexo traçado dos opacos lisos (alvo de render do pedido de reflexo; sob demanda, por quem
            // desenha um opaco liso).
            {
                id: 'reflectance',
                role: 'texture',
                allocation: 'onDemand',
                textureShape: { format: REFRACTION_REFLECTANCE_FORMAT, sizeFromCanvas: true },
            },
            // Séries temporais (spec 037; spec 042, T047): a radiância, o albedo e a fração com ruído de cada pixel — o
            // pixel que guarda o valor exato leva o do quadro anterior à fatia de agora.
            { ...target('radiance', REFRACTION_RADIANCE_FORMAT), history: { depth: 2 } },
            // Série temporal (spec 037): o ponto de agora e o do quadro anterior (quem mede o quanto a imagem que a água
            // ou o vidro levam andou: o movimento da refração).
            { ...target('hit', REFRACTION_HIT_FORMAT), history: { depth: 2 } },
            // Série temporal (spec 037): o último traçado de cada pixel — o representante de agora o compara com o
            // traçado dele ou de um vizinho pela posição da amostra mais próxima: o que o bloco mostra mudou?
            { ...target('trace', REFRACTION_TRACE_FORMAT), history: { depth: 2 } },
            { ...target('albedo', REFRACTION_ALBEDO_FORMAT), history: { depth: 2 } },
            // A fração da luz de cada pixel que veio por caminhos com sorteio (a de ruído, que o filtro do sinal limpa).
            { ...target('noise', 'r32float'), history: { depth: 2 } },
            // A mudança da cena por bloco (sob demanda, por quem recomeça históricos: com ela alocada, o estágio a
            // mede pelas marcas de movimento que o traçado deixa no alfa de `albedo`).
            transient(target('gradient', REFRACTION_GRADIENT_FORMAT)),
            // A fila compacta: o texel i guarda o pixel do i-ésimo pedido (a largura do canvas linha a linha).
            transient(target('queue', REFRACTION_QUEUE_FORMAT)),
            {
                id: 'queueCount',
                role: 'indirect',
                schema: SetCountSchema,
                count: 1,
                upload: 'never',
                allocation: 'onDemand',
            },
            // As rodadas do traçado ao fim das quais ainda havia caminho vivo no quadro (escrita pela GPU; o estágio a lê
            // de volta para despachar só as rodadas que os caminhos usam).
            {
                id: 'roundCount',
                role: 'indirect',
                schema: SetCountSchema,
                count: 1,
                upload: 'never',
                allocation: 'onDemand',
            },
            {
                id: 'frame',
                role: 'storage-texture',
                allocation: 'onDemand',
                textureShape: {
                    format: 'rgba32uint',
                    width: 2 * REFRACTION_MAX_MEDIA.value + 2,
                    height: 1,
                    access: 'write-only',
                },
                // Série (spec 037): o traçado escreve a fatia do quadro; o pedido do volume, gravado antes dele, lê a
                // anterior (a pilha de meios que o traçado do quadro anterior deixou).
                history: { depth: 2 },
            },
        ]);
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
