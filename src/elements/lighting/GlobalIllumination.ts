import { declareViewScope } from '../../scene/flows/frameAccess';
import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import { viewScoped, type GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type { SceneContribution } from '../../scene/shaders/WgslPoint';
import {
    GiScreenRecordSchema,
    GI_CHANGE_WORDS,
    GI_GRID,
    GI_IRRADIANCE_TEXELS,
    GI_MAX_CASCADES,
    GI_MAX_PROBES,
    GI_PROBE_TEXTURE_SIZE,
    GI_SCREEN_TILE_MIN,
    GI_VISIBILITY_TEXELS,
    GlobalIlluminationSchema,
    ProbeStateSchema,
} from './schemas';
import { giContributions } from './points';
import { TRANSPORT_BUDGET, type TransportBudget } from '../scene/transportBudget';
import { wordBuffer } from '../gpu/compute/schemas';

/** Nível de qualidade (raios por sonda, fração das sondas por quadro, fótons por quadro). */
export type GlobalIlluminationQuality = 'low' | 'medium' | 'high';

/** Valores de cada qualidade (spec 033, R9). */
export const GI_QUALITY: Readonly<
    Record<
        GlobalIlluminationQuality,
        {
            raysPerProbe: number;
            probeFraction: number;
            screenRays: number;
            screenTile: number;
            screenFraction: number;
        }
    >
> = {
    low: {
        raysPerProbe: 64,
        probeFraction: 0.0625,
        screenRays: 8,
        screenTile: 16,
        screenFraction: 0.25,
    },
    medium: {
        raysPerProbe: 64,
        probeFraction: 0.125,
        // 16 (spec 034, T059): com 8, a caixa de Cornell média tinha 1,2 % de cintilação e 7,6 % de manchas (≤ 1 % e
        // ≤ 7 % no `giNoise`); com 16, 0,8 % e 6,1 %.
        screenRays: 16,
        screenTile: 8,
        screenFraction: 0.5,
    },
    // 128 raios por sonda do mundo e as sondas de tela em dias alternados (spec 034, T060e): com o cache nas superfícies
    // (T059) os acertos dos raios não leem mais as sondas do mundo, que ficaram para o que as de tela não cobrem — medido
    // na cena do `budget` (1280 × 720): a GI de 30,9 para 17,7 ms; `giNoise` alto igual (Cornell: manchas 2,35 %,
    // cintilação 0,38 %; janela: 0,70 % e 0,24 %).
    high: {
        raysPerProbe: 128,
        probeFraction: 0.5,
        screenRays: 32,
        screenTile: 4,
        screenFraction: 0.5,
    },
};

/** Valores de uma `GlobalIllumination`. */
export interface GlobalIlluminationValues {
    /** Liga a iluminação global. Default `true`. */
    readonly enabled?: boolean;
    /** Qualidade (raios por sonda, fração por quadro, sondas de tela). Default `'medium'`. */
    readonly quality?: GlobalIlluminationQuality;
    /** Rebatimentos da luz indireta, em 1–8. Default 3. */
    readonly bounces?: number;
    /** Raios por sonda (substitui o da qualidade): 32, 64, 128 ou 256. */
    readonly raysPerProbe?: number;
    /** Fração das sondas atualizadas por quadro, em (0, 1] (substitui a da qualidade). */
    readonly probeFraction?: number;
    /**
     * Histerese do acúmulo nas sondas, em [0,8; 0,995]. Default 0,97. É o piso: as sondas com ruído sobem pela variância
     * até 0,995, o bastante para o ruído da média ficar em 0,5 % (spec 034, T052); a mudança de luz cai para a de
     * resposta.
     */
    readonly hysteresis?: number;
    /** Cascatas de sondas, em 1–4. Default 3. */
    readonly cascades?: number;
    /**
     * Espaçamento das sondas do mundo na cascata mais fina (m); as seguintes dobram. Default 1. As sondas do mundo dão a
     * luz rebatida fora da tela (e os rebatimentos nos pontos fora dela): paredes mais finas que cerca de metade do
     * espaçamento podem deixar vazar luz ali — o espaçamento da cena fica abaixo do dobro da parede mais fina que separa
     * luz de escuro. O ponto amostrado sai da superfície pela normal (0,1 do espaçamento) e para a câmera (0,3), contra o
     * vazamento nas quinas.
     */
    readonly probeSpacing?: number;
    /**
     * Coleta final na tela (R2 adendo): sondas de tela a cada 8 × 8 pixels lançam raios das superfícies visíveis — a
     * luz rebatida de perto (cantos, sombras da luz rebatida) exata; as sondas do mundo dão o resto. Default `true`.
     */
    readonly screenGather?: boolean;
    /** Raios por sonda de tela por quadro (substitui o da qualidade): 4, 8, 16, 32 ou 64. */
    readonly screenRays?: number;
    /**
     * Pixels por lado do ladrilho de uma sonda de tela num alvo de 1080 linhas (substitui o da qualidade): 4, 8 ou 16;
     * dobra a cada dobro da altura (8 px em 4K com o 4 da qualidade alta: a mesma resolução angular). Menor resolve a
     * luz de perto em faces mais estreitas na tela, com mais raios por quadro.
     */
    readonly screenTile?: number;
    /**
     * Fração das sondas de tela que lançam raios por quadro (substitui a da qualidade): 1, 0,5 (xadrez) ou 0,25 (2 × 2).
     * As outras herdam o histórico reprojetado; a recém-descoberta (sem histórico) sempre lança.
     */
    readonly screenFraction?: number;
    /**
     * Centro fixo do volume de sondas (m). Sem ele, as cascatas acompanham a câmera — o certo para cenas abertas; um
     * interior visto de fora (a câmera fora do volume que importa) fixa o centro nele.
     */
    readonly center?: readonly number[];
}

/** Dado de uma `GlobalIllumination`: os parâmetros de autoria. */
export interface GlobalIlluminationData {
    enabled: boolean;
    /**
     * A luz global nos caminhos de luz do `Renderer` (`lightPaths.globalIllumination`): desligada lá, a GI não roda
     * mesmo com `enabled`. Escrito pelo renderizador; `true` sem ele.
     */
    lightPath: boolean;
    bounces: number;
    raysPerProbe: number;
    probeFraction: number;
    hysteresis: number;
    cascades: number;
    probeSpacing: number;
    screenGather: boolean;
    screenRays: number;
    screenTile: number;
    screenFraction: number;
    /**
     * Os orçamentos do transporte (do `Renderer`; spec 042, T068), constantes de preparação do kernel da luz direta: os
     * pontos de espalhamento por raio num meio, as luzes somadas sem escolha e as candidatas.
     */
    scatterSamples: number;
    exactLights: number;
    lightCandidates: number;
    /** Centro fixo do volume de sondas, ou vazio (as cascatas acompanham a câmera). */
    center: number[];
    /**
     * vec4f de uma fatia do histórico das sondas de tela (ladrilhos × (3 + gerações)), reservados pelo estágio das
     * sondas para o tamanho do alvo (`reserveScreenHistory`); 1 até lá.
     */
    screenRecords: number;
    /**
     * O uniform, num registro (escrito pelo estágio das sondas a cada quadro: cascatas, raios, rotação) — separado dos
     * valores de autoria, cujos nomes não são os do layout.
     */
    params: [Record<string, number[]>];
}

/** Raios por sonda aceitos. */
export const GI_RAYS_PER_PROBE = [32, 64, 128, 256] as const;
/** Raios por sonda de tela aceitos. */
export const GI_SCREEN_RAYS = [4, 8, 16, 32, 64] as const;
/** Lados do ladrilho de uma sonda de tela aceitos (px num alvo de 1080 linhas). */
export const GI_SCREEN_TILES = [4, 8, 16] as const;
/** Frações das sondas de tela por quadro aceitas. */
export const GI_SCREEN_FRACTIONS = [1, 0.5, 0.25] as const;
const RAYS = GI_RAYS_PER_PROBE;
const SCREEN_RAYS = GI_SCREEN_RAYS;
const SCREEN_TILES = GI_SCREEN_TILES;
const SCREEN_FRACTIONS = GI_SCREEN_FRACTIONS;

/**
 * Os valores da GI que o perfil do `Renderer` preenche quando a cena não os fixa: os da qualidade e, desde a spec 042
 * (T067), os rebatimentos, as cascatas, o espaçamento das sondas do mundo e a coleta final na tela.
 */
export interface GlobalIlluminationProfileValues {
    raysPerProbe: number;
    probeFraction: number;
    screenRays: number;
    screenTile: number;
    screenFraction: number;
    bounces: number;
    cascades: number;
    probeSpacing: number;
    screenGather: boolean;
}

/** O nome de um valor da GI que o perfil preenche. */
export type GlobalIlluminationProfileField = keyof GlobalIlluminationProfileValues;

/** Os valores que uma qualidade dá (o `quality` da autoria fixa estes, não os outros do perfil). */
const QUALITY_FIELDS = [
    'raysPerProbe',
    'probeFraction',
    'screenRays',
    'screenTile',
    'screenFraction',
] as const satisfies readonly GlobalIlluminationProfileField[];

const PROFILE_FIELDS: readonly GlobalIlluminationProfileField[] = [
    ...QUALITY_FIELDS,
    'bounces',
    'cascades',
    'probeSpacing',
    'screenGather',
];

/** Os valores do perfil que não são da qualidade, iguais em todo perfil: os de antes da spec 042. */
export const GI_PROFILE_DEFAULTS = {
    bounces: 3,
    cascades: 3,
    probeSpacing: 1,
    screenGather: true,
} as const;

/** Lado do atlas de um mapa octaédrico de `texels` com borda de 1 texel. */
export function giAtlasSize(texels: number): readonly [number, number] {
    const tile = texels + 2;
    return [GI_GRID[0] * GI_GRID[2] * tile, GI_GRID[1] * GI_MAX_CASCADES * tile];
}

/**
 * Valida os valores de autoria.
 * @throws RangeError fora dos intervalos documentados.
 */
function validate(
    d: Omit<
        GlobalIlluminationData,
        | 'params'
        | 'screenRecords'
        | 'lightPath'
        | 'scatterSamples'
        | 'exactLights'
        | 'lightCandidates'
    >,
): void {
    const check = (ok: boolean, what: string): void => {
        if (!ok) throw new RangeError(`GlobalIllumination: ${what}.`);
    };
    check(
        Number.isInteger(d.bounces) && d.bounces >= 1 && d.bounces <= 8,
        `bounces ${d.bounces} fora de 1–8`,
    );
    check(
        (RAYS as readonly number[]).includes(d.raysPerProbe),
        `raysPerProbe ${d.raysPerProbe} fora de {32, 64, 128, 256}`,
    );
    check(
        d.probeFraction > 0 && d.probeFraction <= 1,
        `probeFraction ${d.probeFraction} fora de (0, 1]`,
    );
    check(
        d.hysteresis >= 0.8 && d.hysteresis <= 0.995,
        `hysteresis ${d.hysteresis} fora de [0,8; 0,995]`,
    );
    check(
        Number.isInteger(d.cascades) && d.cascades >= 1 && d.cascades <= GI_MAX_CASCADES,
        `cascades ${d.cascades} fora de 1–${GI_MAX_CASCADES}`,
    );
    check(d.probeSpacing > 0, `probeSpacing ${d.probeSpacing} deve ser > 0`);
    check(
        (SCREEN_RAYS as readonly number[]).includes(d.screenRays),
        `screenRays ${d.screenRays} fora de {4, 8, 16, 32, 64}`,
    );
    check(
        (SCREEN_TILES as readonly number[]).includes(d.screenTile),
        `screenTile ${d.screenTile} fora de {4, 8, 16}`,
    );
    check(
        (SCREEN_FRACTIONS as readonly number[]).includes(d.screenFraction),
        `screenFraction ${d.screenFraction} fora de {1, 0,5, 0,25}`,
    );
}

/**
 * Iluminação global (Camada 3, spec 033): a luz rebatida da cena, física e estável, sem mudar materiais nem desenho.
 * Sondas em cascatas centradas na câmera lançam raios pela estrutura de raios (`RayScene`); cada acerto é sombreado com
 * o material da entidade (as mesmas funções `material` do desenho), a luz direta com raio de sombra e a irradiância das
 * sondas do rebatimento anterior; os raios que escapam leem o céu. As sondas guardam a irradiância e a visibilidade em
 * mapas octaédricos (a visibilidade de Chebyshev impede o vazamento pelas paredes) com acúmulo temporal no espaço delas.
 * Sobre elas, a coleta final na tela: sondas de tela nas superfícies visíveis lançam os próprios raios (o primeiro
 * rebatimento exato de perto; os seguintes pelas sondas de tela do quadro anterior e, fora da tela, pelas do mundo) e são
 * filtradas pelo ruído estimado. O acúmulo das duas tem histerese adaptativa: parado, converge e fica estável; quando a
 * luz muda de verdade (uma luz acende, a geometria muda), responde em poucos quadros sem rastro.
 * As cáusticas (a luz pelos caminhos especulares) são do recurso `Caustics` (spec 034). A luz indireta chega ao desenho pelo
 * ponto `scene_indirect_lighting` (`closure_indirect`); com ela na cena, os estágios padrão retiram o hemisfério. Mudar valores
 * vale no quadro seguinte, sem recompilar.
 */
export class GlobalIllumination extends Entity<GlobalIlluminationData> implements Resource {
    /** Parâmetros (uniform). */
    static readonly schema = GlobalIlluminationSchema;

    static {
        // O que desta classe é de cada vista do quadro (spec 044, US6).
        declareViewScope(GlobalIlluminationSchema.name);
    }

    state: ResourceState = ResourceState.Uninitialized;
    /**
     * Os valores fixados pela autoria (na construção; os da qualidade, todos por `quality`): o perfil do `Renderer` não
     * os muda; os outros vêm dele (spec 034, T079; spec 042, T067).
     */
    readonly authored: ReadonlySet<GlobalIlluminationProfileField>;

    constructor(values: GlobalIlluminationValues = {}) {
        super();
        this.authored = new Set(
            PROFILE_FIELDS.filter(
                (k) =>
                    values[k] !== undefined
                    || (values.quality !== undefined
                        && (QUALITY_FIELDS as readonly string[]).includes(k)),
            ),
        );
        const q = GI_QUALITY[values.quality ?? 'medium'];
        const data = {
            enabled: values.enabled ?? true,
            bounces: values.bounces ?? GI_PROFILE_DEFAULTS.bounces,
            raysPerProbe: values.raysPerProbe ?? q.raysPerProbe,
            probeFraction: values.probeFraction ?? q.probeFraction,
            hysteresis: values.hysteresis ?? 0.97,
            cascades: values.cascades ?? GI_PROFILE_DEFAULTS.cascades,
            probeSpacing: values.probeSpacing ?? GI_PROFILE_DEFAULTS.probeSpacing,
            screenGather: values.screenGather ?? GI_PROFILE_DEFAULTS.screenGather,
            screenRays: values.screenRays ?? q.screenRays,
            screenTile: values.screenTile ?? q.screenTile,
            screenFraction: values.screenFraction ?? q.screenFraction,
            center: values.center === undefined ? [] : [...values.center],
        };
        validate(data);
        this.data = {
            ...data,
            lightPath: true,
            scatterSamples: TRANSPORT_BUDGET.scatterSamples,
            exactLights: TRANSPORT_BUDGET.exactLights,
            lightCandidates: TRANSPORT_BUDGET.lightCandidates,
            screenRecords: 1,
            params: [GlobalIlluminationSchema.applyDefaults({}) as Record<string, number[]>],
        };
    }

    /** Aplica uma qualidade (raios por sonda, fração por quadro, sondas de tela), fixada pela autoria. */
    set quality(q: GlobalIlluminationQuality) {
        const v = GI_QUALITY[q];
        for (const k of QUALITY_FIELDS)
            (this.authored as Set<GlobalIlluminationProfileField>).add(k);
        this.data.raysPerProbe = v.raysPerProbe;
        this.data.probeFraction = v.probeFraction;
        this.data.screenRays = v.screenRays;
        this.data.screenTile = v.screenTile;
        this.data.screenFraction = v.screenFraction;
    }

    /**
     * Os valores do `Renderer` (spec 034, T079; spec 042, T067 e T068): os que a autoria não fixou, o caminho de luz e
     * os orçamentos do transporte. Só escreve o que muda.
     */
    fromRenderer(
        values: Readonly<GlobalIlluminationProfileValues>,
        lightPath: boolean,
        transport: TransportBudget,
    ): void {
        const d = this.rawData;
        const data = this.data as Record<GlobalIlluminationProfileField, number | boolean>;
        for (const k of PROFILE_FIELDS)
            if (!this.authored.has(k) && d[k] !== values[k]) data[k] = values[k];
        if (d.lightPath !== lightPath) this.data.lightPath = lightPath;
        if (d.scatterSamples !== transport.scatterSamples)
            this.data.scatterSamples = transport.scatterSamples;
        if (d.exactLights !== transport.exactLights) this.data.exactLights = transport.exactLights;
        if (d.lightCandidates !== transport.lightCandidates)
            this.data.lightCandidates = transport.lightCandidates;
    }

    /** Valida os valores atuais (o estágio chama antes de usá-los; um valor inválido mantém o anterior). */
    validate(): void {
        validate(this.rawData);
    }

    /** O que cada estágio das sondas (um por vista do quadro, spec 044) reservou do histórico das sondas de tela. */
    private readonly screenReserves = new Map<object, number>();

    /**
     * Reserva o histórico das sondas de tela para `records` vec4f por fatia (o estágio das sondas `owner`, quando o alvo
     * dele ou as gerações mudam): vale o maior pedido entre os estágios das vistas — cada vista tem a cópia dela, todas
     * do mesmo tamanho. Quando o tamanho muda, as fatias do canal são realocadas (o histórico recomeça).
     */
    reserveScreenHistory(records: number, owner: object = this): void {
        this.screenReserves.set(owner, Math.max(1, Math.ceil(records)));
        this.applyScreenReserve();
    }

    /** O estágio `owner` saiu (a vista dele saiu da cena): o pedido dele deixa de contar. */
    releaseScreenHistory(owner: object): void {
        if (this.screenReserves.delete(owner) && this.screenReserves.size > 0)
            this.applyScreenReserve();
    }

    private applyScreenReserve(): void {
        const n = Math.max(1, ...this.screenReserves.values());
        if (n === this.rawData.screenRecords) return;
        this.redescribe(this.getDescriptors(), { ...this.rawData, screenRecords: n });
    }

    getDescriptors(): readonly GPUDescriptor[] {
        const atlas = (id: string, format: GPUTextureFormat, texels: number): GPUDescriptor => {
            const [width, height] = giAtlasSize(texels);
            return {
                id,
                role: 'storage-texture',
                textureShape: { format, width, height, access: 'write-only' },
            };
        };
        // Os alvos do tamanho da tela são de cada vista (spec 044, US6).
        const screen = (id: string, format: GPUTextureFormat): GPUDescriptor => ({
            id,
            role: 'storage-texture',
            scope: 'view',
            textureShape: {
                format,
                sizeFromCanvas: true,
                canvasDivisor: GI_SCREEN_TILE_MIN,
                access: 'write-only',
            },
        });
        // Tudo da luz rebatida é de cada vista (spec 044, US6): as cascatas das sondas seguem a câmera, e as sondas de
        // tela e o histórico delas são dela.
        return viewScoped([
            { id: 'params', role: 'uniform', schema: GlobalIllumination.schema },
            {
                id: 'probes',
                role: 'storage-rw',
                schema: ProbeStateSchema,
                count: GI_MAX_PROBES,
                upload: 'never',
                // Série por páginas (spec 034, T060b): uma página por sonda — o carimbo diz se o estado e os acúmulos
                // dela valem (a média recomeça na sonda sem carimbo da época atual).
                history: { depth: 1, pages: { record: ProbeStateSchema.stride } },
            },
            // O estado das sondas para quem lê (o desenho, os raios): deslocamento e estado; a célula (módulo 2048).
            {
                id: 'probeTexture',
                role: 'storage-texture',
                textureShape: {
                    format: 'rgba16float',
                    width: GI_PROBE_TEXTURE_SIZE[0],
                    height: GI_PROBE_TEXTURE_SIZE[1],
                    access: 'write-only',
                },
            },
            atlas('irradiance', 'rgba16float', GI_IRRADIANCE_TEXELS),
            atlas('radiance', 'rgba16float', GI_IRRADIANCE_TEXELS),
            // Distância média e média do quadrado em rg (rgba16float: filtrável e de storage).
            atlas('visibility', 'rgba16float', GI_VISIBILITY_TEXELS),
            // Sondas de tela (R2 adendo), um texel por ladrilho (o menor): posição (xyz, w = válida), normal e irradiância.
            screen('screenProbe', 'rgba32float'),
            screen('screenIrradiance', 'rgba16float'),
            // O histórico do acúmulo das sondas de tela: um canal temporal (spec 037) — a fatia do quadro anterior (as
            // sondas em volta de um ponto) e a do quadro (o acúmulo), sob demanda da coleta final na tela.
            {
                id: 'screenHistory',
                role: 'storage-rw',
                schema: GiScreenRecordSchema,
                count: this.rawData.screenRecords,
                upload: 'never',
                allocation: 'onDemand',
                history: { depth: 2 },
            },
            // A luz e a cena que mudaram (spec 034, T060e; constituição VII): as luzes guardadas e os quadros de resposta,
            // canal temporal (a fatia do anterior lida, a do quadro escrita por `gi_change_main`).
            { ...wordBuffer('change', GI_CHANGE_WORDS * 4), history: { depth: 2 } },
            // Os parâmetros do quadro (spec 042): `params` é o que vem da cena (enviado quando muda); o estágio das sondas
            // monta na GPU o registro do quadro (`frame`: as cascatas pela câmera, o rodízio, a rotação, o tempo) e o
            // copia para `frameParams`, o uniforme que os shaders leem (`gi`).
            {
                id: 'frameParams',
                role: 'uniform',
                schema: GlobalIllumination.schema,
                upload: 'never',
            },
            {
                id: 'frame',
                role: 'storage-rw',
                schema: GlobalIllumination.schema,
                count: 1,
                upload: 'never',
            },
            {
                id: 'sampler',
                role: 'sampler',
                samplerShape: {
                    magFilter: 'linear',
                    minFilter: 'linear',
                    addressModeU: 'clamp-to-edge',
                    addressModeV: 'clamp-to-edge',
                },
            },
        ]);
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }

    /** A luz indireta em `scene_indirect_lighting` (e as cáusticas). */
    getSceneContributions(): readonly SceneContribution[] {
        return giContributions;
    }
}
