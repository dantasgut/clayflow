import { Entity } from '../../scene/contracts/Entity';
import { Caustics } from '../lighting/caustics/Caustics';
import {
    GI_PROFILE_DEFAULTS,
    GI_QUALITY,
    GI_RAYS_PER_PROBE,
    GI_SCREEN_FRACTIONS,
    GI_SCREEN_RAYS,
    GI_SCREEN_TILES,
    GlobalIllumination,
    type GlobalIlluminationProfileValues,
} from '../lighting/GlobalIllumination';
import { GI_MAX_CASCADES } from '../lighting/schemas';
import {
    TRANSPORT_BUDGET,
    validateTransport,
    type TransportBudget,
} from '../scene/transportBudget';
import { Froxels } from '../media/Froxels';
import { CloudLayer } from '../media/clouds/CloudLayer';
import type { CloudQuality } from '../media/clouds/schemas';
import {
    LIGHT_VIEW_ATLAS_PAGES_MAX,
    SHADOW_MAX_VIEWS,
    LightViewAtlas,
} from '../scene/LightViewAtlas';
import { SHADOW_PENUMBRA_SAMPLES, type ShadowMap } from '../scene/ShadowMap';
import { Refraction } from '../lighting/refraction/Refraction';
import { Subsurface } from '../lighting/subsurface/Subsurface';
import { TemporalFilter } from '../lighting/temporal/TemporalFilter';
import { TemporalAntialiasing, type AntialiasingMode } from '../scene/TemporalAntialiasing';

/** Perfil de qualidade do desenho (spec 039, FR-010). */
export type RenderProfile = 'high' | 'medium' | 'low';

/** Valores que um perfil preenche. */
interface ProfileValues {
    /** Interfaces de transmissão por caminho. */
    readonly transmission: number;
    /** Cáusticas ligadas. */
    readonly caustics: boolean;
    /** Fótons por quadro. */
    readonly photons: number;
    /** Traçado em xadrez (Opção B2). */
    readonly checkerboard: boolean;
    /** Quadros entre duas emissões de fótons (Opção B3). */
    readonly causticsInterval: number;
    /**
     * Os valores da luz global: os da qualidade da GI (spec 033 R9) e os rebatimentos, as cascatas, o espaçamento das
     * sondas do mundo e a coleta final na tela (spec 042, T067).
     */
    readonly globalIllumination: Readonly<GlobalIlluminationProfileValues>;
    /** Froxels da névoa por eixo. */
    readonly froxels: readonly [number, number, number];
    /** Lado de cada nível do mapa de sombra virtual em texels (páginas de 128²; spec 034, T060). */
    readonly shadowResolution: number;
    /** Amostras da penumbra. */
    readonly penumbraSamples: number;
    /** Os tetos das sombras (spec 013, R9). */
    readonly shadows: ShadowLimits;
    /** A qualidade das nuvens (spec 041, R15). */
    readonly clouds: CloudQuality;
    /** Amostras por pixel do perfil de difusão da subsuperfície (spec 011, T113; cada pixel recebe 16 vezes isso). */
    readonly subsurfaceSamples: number;
    /** Os orçamentos do transporte de luz (spec 042, R16). */
    readonly transport: TransportBudget;
}

/**
 * Os tetos das sombras de um perfil (spec 013, R9): as vistas de sombra por páginas (uma por luz direcional), as luzes
 * de área com sombra e as páginas físicas por lado do atlas único. As luzes além do teto iluminam sem sombra e geram o
 * evento `shadowUnavailable`.
 */
export interface ShadowLimits {
    /** Vistas de sombra por páginas, no máximo (1 a 16). */
    readonly views: number;
    /**
     * Luzes de área com sombra filtrada, no máximo (até 8). Igual nos três perfis: a que passa do teto tem a sombra por
     * um raio por pixel no desenho (spec 042, T084), mais cara que um canal do filtro em meia resolução.
     */
    readonly areaLights: number;
    /** Páginas físicas por lado do atlas, no máximo (1 a 64). */
    readonly atlasPages: number;
}

const giOf = (q: keyof typeof GI_QUALITY): ProfileValues['globalIllumination'] => {
    const v = GI_QUALITY[q];
    return {
        raysPerProbe: v.raysPerProbe,
        probeFraction: v.probeFraction,
        screenRays: v.screenRays,
        screenTile: v.screenTile,
        screenFraction: v.screenFraction,
        ...GI_PROFILE_DEFAULTS,
    };
};

/**
 * Os perfis (medidos no tanque, `baseline.md`, "Os botões de qualidade" e "Os perfis do renderizador no tanque"): o alto
 * é o padrão de antes da 039 (a mesma imagem); o médio corta o teto de interfaces e os fótons; o baixo, mais fótons. As
 * cáusticas ficam ligadas em todos. A luz global segue as qualidades dela (spec 033 R9: alto, médio e baixo); a névoa,
 * a sombra e a penumbra têm no alto os valores de antes da T079 (a mesma imagem) e, no médio e no baixo, grades menores
 * — os rebatimentos, as cascatas, o espaçamento das sondas do mundo e a coleta final na tela são iguais nos três (os
 * de antes da spec 042); o espaçamento a cena fixa quando tem parede fina (ele é limitado por ela: maior, a luz vaza).
 * Os orçamentos do transporte (`transport`) são os de antes da spec 042 nos três: as vagas por caminho, as luzes somadas
 * sem escolha, as candidatas e os pontos de espalhamento.
 */
export const RENDER_PROFILES: Readonly<Record<RenderProfile, ProfileValues>> = {
    high: {
        transmission: 16,
        caustics: true,
        photons: 65_536,
        checkerboard: false,
        causticsInterval: 1,
        globalIllumination: giOf('high'),
        froxels: [160, 90, 128],
        shadowResolution: 4096,
        penumbraSamples: 9,
        // 64 páginas por lado (e não as 48 de partida da R9): medido no `sun-travel` de três luzes, 48² páginas não
        // bastam a três vistas de 4096² (cada uma pede de 750 a 1400) e a sombra em movimento deixa de bater com a
        // parada; com 64, quatro vistas têm cada uma as páginas de um nível, como no médio e no baixo.
        shadows: { views: 16, areaLights: 8, atlasPages: 64 },
        clouds: {
            steps: 128,
            lightSteps: 6,
            octaves: 3,
            panorama: [256, 128],
            panoramaSteps: 32,
            shadow: { texel: 50, budget: 128 },
            coverageExtent: 256_000,
            coverage: { texel: 31.25, budget: 128 },
            scatter: { size: [160, 32, 160], budget: 200, motion: 40, collisions: 48 },
            marchScale: 2,
        },
        subsurfaceSamples: 16,
        transport: TRANSPORT_BUDGET,
    },
    // O xadrez no médio e no baixo: parado, 1,6 % dos pixels diferem da imagem sem ele (nas bordas), acima do limite da
    // SC-010 — aceito pelo usuário em 2026-10-31 pelos 4–5 ms.
    medium: {
        transmission: 4,
        caustics: true,
        photons: 16_384,
        checkerboard: true,
        causticsInterval: 1,
        globalIllumination: giOf('medium'),
        froxels: [128, 72, 96],
        shadowResolution: 2048,
        penumbraSamples: 4,
        shadows: { views: 8, areaLights: 8, atlasPages: 32 },
        clouds: {
            steps: 64,
            lightSteps: 5,
            octaves: 3,
            panorama: [192, 96],
            panoramaSteps: 24,
            shadow: { texel: 50, budget: 96 },
            coverageExtent: 256_000,
            coverage: { texel: 62.5, budget: 96 },
            scatter: { size: [128, 24, 128], budget: 96, motion: 24, collisions: 32 },
            marchScale: 2,
        },
        subsurfaceSamples: 12,
        transport: TRANSPORT_BUDGET,
    },
    // Teto 4: com 3, o caminho vidro → água → vidro não fecha e a energia restante vira preto (medido no tanque). As
    // cáusticas ficam em todo perfil (decisão do usuário): o baixo só tem menos fótons.
    low: {
        transmission: 4,
        caustics: true,
        photons: 8_192,
        checkerboard: true,
        causticsInterval: 1,
        globalIllumination: giOf('low'),
        froxels: [96, 54, 64],
        shadowResolution: 1024,
        penumbraSamples: 4,
        shadows: { views: 4, areaLights: 8, atlasPages: 16 },
        clouds: {
            steps: 48,
            lightSteps: 4,
            octaves: 3,
            panorama: [128, 64],
            panoramaSteps: 16,
            shadow: { texel: 50, budget: 64 },
            coverageExtent: 256_000,
            coverage: { texel: 125, budget: 64 },
            scatter: { size: [96, 16, 96], budget: 36, motion: 10, collisions: 24 },
            // A marcha, a reconstrução e o aumento custavam ~1,3 ms iguais nos três perfis: no baixo, o alvo reconstruído
            // a 1/16 da tela (a marcha a 1/64 por quadro).
            marchScale: 4,
        },
        subsurfaceSamples: 8,
        transport: TRANSPORT_BUDGET,
    },
};

/** Opções de um `Renderer`. */
export interface RendererOptions {
    /** Perfil inicial. Default `'high'`. */
    readonly profile?: RenderProfile;
    /** Modo do antisserrilhado. Default `'temporal'`. */
    readonly antialiasing?: AntialiasingMode;
}

/** Caminhos de luz (como o Light Paths do Cycles): os limites por caminho traçado. */
export interface LightPaths {
    /** A refração traçada ligada (os transmissivos mostram o que está atrás pelo traçado). */
    refraction: boolean;
    /**
     * O reflexo traçado dos opacos lisos ligado (spec 011, T114; default `true`): numa cena com a estrutura de raios
     * (`RayScene`: a da luz global ou a dos transmissivos), o metal polido, o verniz e o plástico brilhante mostram o
     * reflexo nítido do céu, do chão e dos vizinhos — um raio por pixel onde o lobo é liso. Desligado ou sem a
     * estrutura, o lobo fica com a luz indireta da cena (as sondas, o hemisfério).
     */
    reflection: boolean;
    /** Interfaces de transmissão cruzadas por caminho, em 1–32. */
    transmission: number;
    /** A luz global ligada (a `GlobalIllumination` da cena roda; desligada aqui, não roda mesmo ligada nela). */
    globalIllumination: boolean;
}

/**
 * A luz global da cena pelo renderizador (os valores da `GlobalIllumination` que o perfil preenche; os que a autoria
 * fixou na GI valem por cima). A densidade das sondas é a fração das do mundo atualizadas por quadro e o ladrilho das de
 * tela.
 */
export interface GlobalIlluminationSettings {
    /** Raios por sonda do mundo: 32, 64, 128 ou 256. */
    raysPerProbe: number;
    /** Fração das sondas do mundo atualizadas por quadro, em (0, 1]. */
    probeFraction: number;
    /** Raios por sonda de tela: 4, 8, 16, 32 ou 64. */
    screenRays: number;
    /** Lado do ladrilho de uma sonda de tela em px num alvo de 1080 linhas: 4, 8 ou 16. */
    screenTile: number;
    /** Fração das sondas de tela que lançam raios por quadro: 1, 0,5 ou 0,25. */
    screenFraction: number;
    /** Rebatimentos da luz indireta, inteiro em 1–8. */
    bounces: number;
    /** Cascatas de sondas do mundo, inteiro em 1–4. */
    cascades: number;
    /** Espaçamento das sondas do mundo na cascata mais fina (m), maior que zero. */
    probeSpacing: number;
    /** A coleta final na tela (as sondas de tela). */
    screenGather: boolean;
}

/**
 * Os orçamentos do transporte de luz (spec 042, R16): mudar um prepara de novo os kernels que o leem.
 * @throws RangeError ao atribuir um valor fora do intervalo (o anterior fica).
 */
export type TransportSettings = { -readonly [K in keyof TransportBudget]: TransportBudget[K] };

/** A névoa (os `Froxels` da cena). */
export interface FogSettings {
    /** Froxels por eixo (x, y na tela, z em fatias da profundidade), inteiros em 1–2048. */
    resolution: readonly [number, number, number];
}

/** As sombras das luzes (os `ShadowMap`; o que a autoria fixou num mapa vale por cima). */
export interface ShadowSettings {
    /** Lado do mapa em texels, inteiro em 1–8192. */
    resolution: number;
    /** Amostras da penumbra: 1, 4 ou 9. */
    penumbraSamples: number;
    /**
     * Luzes com sombra por páginas ao mesmo tempo, no máximo (as vistas de sombra: uma por luz direcional), inteiro em
     * 1–16 (spec 013). As luzes além dele, na ordem de entrada na cena, iluminam sem sombra e geram `shadowUnavailable`.
     */
    views: number;
    /** Luzes de área com sombra ao mesmo tempo, no máximo (inteiro ≥ 0; spec 013). */
    areaLights: number;
    /** Páginas físicas por lado do atlas único das sombras, no máximo, inteiro em 1–64 (spec 013). */
    atlasPages: number;
}

/** O traçado: como o trabalho dos caminhos se distribui pelos quadros (spec 039, Opção B). */
export interface TracingSettings {
    /** Metade dos blocos 2×2 traçada por quadro, em xadrez (B2): parado, converge à imagem sem ele. */
    checkerboard: boolean;
}

/** O transporte das cáusticas: a luz que passa por vidro, água e metal liso até uma superfície difusa. */
export interface CausticsSettings {
    /** Ligado. */
    enabled: boolean;
    /** Fótons por quadro (≥ 0). */
    photons: number;
    /** Lado da célula do hash em m (> 0). */
    cellSize: number;
    /** Quadros entre duas emissões de fótons (≥ 1; parado, a mesma imagem; em movimento, o atraso do intervalo). */
    interval: number;
    /**
     * A meia largura (m) da janela em volta da vista em que os fótons são lançados (0 = metade do alcance do hash): numa
     * cena de água ampla, as cáusticas só no fundo perto de quem olha — fora dela a luz atravessa a água em linha reta.
     */
    reach: number;
}

/** O espalhamento sob a superfície (os materiais com `bsdf.subsurface`: pele, cera, mármore; spec 011, T113). */
export interface SubsurfaceSettings {
    /** A difusão entre pixels e a luz que atravessa as partes finas ligadas (desligadas, o lobo responde só no ponto). */
    enabled: boolean;
    /**
     * Amostras do perfil por pixel, em 1–64 (o custo do passe cresce com elas). Os conjuntos se repetem a cada 4 × 4 pixels
     * e a soma à cor faz a média do bloco: com menos amostras, a luz difundida perde detalhe fino.
     */
    samples: number;
}

/**
 * Renderer — a configuração do desenho de uma cena num lugar só (spec 039, FR-010/FR-011): os caminhos de luz, as
 * cáusticas, a luz global, a névoa, as sombras (spec 034, T079), o antisserrilhado, o filtro temporal e o perfil de
 * qualidade que preenche os valores. A refração de cada
 * objeto continua no material dele (o fechamento do grafo: transmissão, IOR, Abbe, absorção); aqui ficam só os limites
 * do traçado e o espaço que o desenho pode gastar.
 *
 * Uma entidade com as partes que os estágios leem pelos slots (`TemporalAntialiasing`, `TemporalFilter`, `Refraction`);
 * as `Caustics` entram na cena com o primeiro transmissivo (os estágios padrão as inserem; sem transmissivo, a luz
 * global não muda) e o `Subsurface` com o primeiro material com subsuperfície. Os estágios padrão inserem um por cena; a C4 acrescenta a saída e os alvos do quadro.
 */
export class Renderer extends Entity {
    /** Antisserrilhado da cena: o modo e a sequência das posições da amostra dentro do pixel. */
    readonly antialiasing: TemporalAntialiasing;
    /** Acumulador temporal de pixel (o filtro do sinal traçado). */
    readonly temporalFilter: TemporalFilter;
    /** Os limites dos caminhos traçados. */
    readonly lightPaths: LightPaths;
    /** O transporte das cáusticas. */
    readonly caustics: CausticsSettings;
    /** A distribuição do traçado pelos quadros. */
    readonly tracing: TracingSettings;
    /** A luz global da cena. */
    readonly globalIllumination: GlobalIlluminationSettings;
    /** A névoa da cena. */
    readonly fog: FogSettings;
    /** As sombras da cena. */
    readonly shadows: ShadowSettings;
    /** Os orçamentos do transporte de luz. */
    readonly transport: TransportSettings;
    /** @internal O Resource que os estágios de refração leem. */
    readonly refractionResource: Refraction;
    /** @internal O Resource que os estágios de cáusticas leem (inserido com o primeiro transmissivo). */
    readonly causticsResource: Caustics;
    /** O espalhamento sob a superfície. */
    readonly subsurface: SubsurfaceSettings;
    /** @internal O Resource que o desenho lê (inserido com o primeiro material com subsuperfície). */
    readonly subsurfaceResource: Subsurface;
    #profile: RenderProfile;
    /** Os valores da luz global, da névoa e das sombras (empurrados aos recursos adotados). */
    #gi: GlobalIlluminationProfileValues = giOf('high');
    #giOn = true;
    #froxels: readonly [number, number, number] = RENDER_PROFILES.high.froxels;
    #shadowResolution = RENDER_PROFILES.high.shadowResolution;
    #penumbraSamples = RENDER_PROFILES.high.penumbraSamples;
    #shadowLimits: ShadowLimits = RENDER_PROFILES.high.shadows;
    #clouds: CloudQuality = RENDER_PROFILES.high.clouds;
    #transport: TransportBudget = TRANSPORT_BUDGET;
    /** Os recursos da cena que seguem o renderizador (os estágios padrão adotam os que entram). */
    readonly #adopted = new Set<
        GlobalIllumination | Froxels | ShadowMap | LightViewAtlas | CloudLayer
    >();

    constructor(options: RendererOptions = {}) {
        super();
        this.data = {};
        this.antialiasing = new TemporalAntialiasing({ mode: options.antialiasing ?? 'temporal' });
        this.temporalFilter = new TemporalFilter();
        this.refractionResource = new Refraction();
        this.causticsResource = new Caustics();
        this.subsurfaceResource = new Subsurface();
        this.add(this.antialiasing).add(this.temporalFilter).add(this.refractionResource);
        const refraction = this.refractionResource;
        const caustics = this.causticsResource;
        const subsurface = this.subsurfaceResource;
        // eslint-disable-next-line @typescript-eslint/no-this-alias -- os acessores dos grupos leem o estado privado.
        const self = this;
        this.lightPaths = {
            get refraction() {
                return refraction.enabled;
            },
            set refraction(on: boolean) {
                refraction.enabled = on;
            },
            get reflection() {
                return refraction.reflection;
            },
            set reflection(on: boolean) {
                refraction.reflection = on;
            },
            get transmission() {
                return refraction.maxInterfaces;
            },
            set transmission(n: number) {
                refraction.maxInterfaces = n;
            },
            get globalIllumination() {
                return self.#giOn;
            },
            set globalIllumination(on: boolean) {
                self.#giOn = on;
                self.push();
            },
        };
        const giField = (
            k: Exclude<keyof GlobalIlluminationProfileValues, 'screenGather'>,
            accepted: (v: number) => boolean,
            range: string,
        ): PropertyDescriptor => ({
            enumerable: true,
            get: () => this.#gi[k],
            set: (v: number) => {
                if (!accepted(v))
                    throw new RangeError(`Renderer: globalIllumination.${k} ${v} fora de ${range}`);
                this.#gi[k] = v;
                this.push();
            },
        });
        const among = (list: readonly number[]) => (v: number) => list.includes(v);
        this.globalIllumination = Object.defineProperties({} as GlobalIlluminationSettings, {
            raysPerProbe: giField('raysPerProbe', among(GI_RAYS_PER_PROBE), '{32, 64, 128, 256}'),
            probeFraction: giField('probeFraction', (v) => v > 0 && v <= 1, '(0, 1]'),
            screenRays: giField('screenRays', among(GI_SCREEN_RAYS), '{4, 8, 16, 32, 64}'),
            screenTile: giField('screenTile', among(GI_SCREEN_TILES), '{4, 8, 16}'),
            screenFraction: giField('screenFraction', among(GI_SCREEN_FRACTIONS), '{1, 0,5, 0,25}'),
            bounces: giField('bounces', (v) => Number.isInteger(v) && v >= 1 && v <= 8, '1–8'),
            cascades: giField(
                'cascades',
                (v) => Number.isInteger(v) && v >= 1 && v <= GI_MAX_CASCADES,
                `1–${GI_MAX_CASCADES}`,
            ),
            probeSpacing: giField('probeSpacing', (v) => v > 0, '(0, ∞)'),
            screenGather: {
                enumerable: true,
                get: () => this.#gi.screenGather,
                set: (on: boolean) => {
                    this.#gi.screenGather = on;
                    this.push();
                },
            },
        });
        this.transport = Object.defineProperties(
            {} as TransportSettings,
            Object.fromEntries(
                (Object.keys(TRANSPORT_BUDGET) as (keyof TransportBudget)[]).map((k) => [
                    k,
                    {
                        enumerable: true,
                        get: () => this.#transport[k],
                        set: (v: number) => {
                            const next = { ...this.#transport, [k]: v };
                            validateTransport(next);
                            this.#transport = next;
                            this.push();
                        },
                    },
                ]),
            ),
        );
        this.fog = {
            get resolution() {
                return self.#froxels;
            },
            set resolution(grid: readonly [number, number, number]) {
                if (
                    grid.length !== 3
                    || !grid.every((n) => Number.isInteger(n) && n >= 1 && n <= 2048)
                )
                    throw new RangeError(
                        `Renderer: fog.resolution [${grid.join(', ')}] fora de 1–2048 por eixo`,
                    );
                self.#froxels = [grid[0], grid[1], grid[2]];
                self.push();
            },
        };
        this.shadows = {
            get resolution() {
                return self.#shadowResolution;
            },
            set resolution(n: number) {
                if (!Number.isInteger(n) || n < 1 || n > 8192)
                    throw new RangeError(`Renderer: shadows.resolution ${n} fora de 1–8192`);
                self.#shadowResolution = n;
                self.push();
            },
            get penumbraSamples() {
                return self.#penumbraSamples;
            },
            set penumbraSamples(n: number) {
                if (!(SHADOW_PENUMBRA_SAMPLES as readonly number[]).includes(n))
                    throw new RangeError(
                        `Renderer: shadows.penumbraSamples ${n} fora de {1, 4, 9}`,
                    );
                self.#penumbraSamples = n;
                self.push();
            },
            get views() {
                return self.#shadowLimits.views;
            },
            set views(n: number) {
                if (!Number.isInteger(n) || n < 1 || n > SHADOW_MAX_VIEWS)
                    throw new RangeError(
                        `Renderer: shadows.views ${n} fora de 1–${SHADOW_MAX_VIEWS}`,
                    );
                self.#shadowLimits = { ...self.#shadowLimits, views: n };
                self.push();
            },
            get areaLights() {
                return self.#shadowLimits.areaLights;
            },
            set areaLights(n: number) {
                if (!Number.isInteger(n) || n < 0)
                    throw new RangeError(`Renderer: shadows.areaLights ${n} precisa ser ≥ 0`);
                self.#shadowLimits = { ...self.#shadowLimits, areaLights: n };
                self.push();
            },
            get atlasPages() {
                return self.#shadowLimits.atlasPages;
            },
            set atlasPages(n: number) {
                if (!Number.isInteger(n) || n < 1 || n > LIGHT_VIEW_ATLAS_PAGES_MAX)
                    throw new RangeError(
                        `Renderer: shadows.atlasPages ${n} fora de 1–${LIGHT_VIEW_ATLAS_PAGES_MAX}`,
                    );
                self.#shadowLimits = { ...self.#shadowLimits, atlasPages: n };
                self.push();
            },
        };
        this.tracing = {
            get checkerboard() {
                return refraction.checkerboard;
            },
            set checkerboard(on: boolean) {
                refraction.checkerboard = on;
            },
        };
        this.caustics = {
            get enabled() {
                return caustics.enabled;
            },
            set enabled(on: boolean) {
                caustics.enabled = on;
            },
            get photons() {
                return caustics.photons;
            },
            set photons(n: number) {
                caustics.photons = n;
            },
            get cellSize() {
                return caustics.cellSize;
            },
            set cellSize(m: number) {
                caustics.cellSize = m;
            },
            get interval() {
                return caustics.interval;
            },
            set interval(n: number) {
                caustics.interval = n;
            },
            get reach() {
                return caustics.reach;
            },
            set reach(m: number) {
                caustics.reach = m;
            },
        };
        this.subsurface = {
            get enabled() {
                return subsurface.enabled;
            },
            set enabled(on: boolean) {
                subsurface.enabled = on;
            },
            get samples() {
                return subsurface.samples;
            },
            set samples(n: number) {
                subsurface.samples = n;
            },
        };
        this.#profile = options.profile ?? 'high';
        this.apply(RENDER_PROFILES[this.#profile]);
    }

    /** O perfil de qualidade. */
    get profile(): RenderProfile {
        return this.#profile;
    }

    /**
     * Troca o perfil: o quadro seguinte usa os valores dele; o espaço de trabalho dos estágios cresce ou encolhe com
     * eles (spec 039, a C2 realoca). Ajustes feitos depois (ex.: `lightPaths.transmission`) valem por cima do perfil.
     * @throws RangeError para um perfil desconhecido.
     */
    set profile(profile: RenderProfile) {
        const values = (RENDER_PROFILES as Partial<Record<string, ProfileValues>>)[profile];
        if (values === undefined)
            throw new RangeError(`Renderer: perfil desconhecido '${profile}'`);
        this.#profile = profile;
        this.apply(values);
    }

    private apply(values: ProfileValues): void {
        this.lightPaths.transmission = values.transmission;
        this.caustics.enabled = values.caustics;
        this.caustics.photons = values.photons;
        this.tracing.checkerboard = values.checkerboard;
        this.caustics.interval = values.causticsInterval;
        this.subsurface.samples = values.subsurfaceSamples;
        this.#gi = { ...values.globalIllumination };
        this.#froxels = values.froxels;
        this.#shadowResolution = values.shadowResolution;
        this.#penumbraSamples = values.penumbraSamples;
        this.#shadowLimits = values.shadows;
        this.#clouds = values.clouds;
        this.#transport = values.transport;
        this.push();
    }

    /**
     * Passa a seguir o renderizador (spec 034, T079; spec 041): a luz global, os froxels, os mapas de sombra e a camada de
     * nuvens da cena recebem os
     * valores dele agora e a cada mudança (o perfil, um ajuste). Os estágios padrão adotam os que entram na cena.
     */
    adopt(resource: GlobalIllumination | Froxels | ShadowMap | LightViewAtlas | CloudLayer): void {
        this.#adopted.add(resource);
        this.pushTo(resource);
    }

    /** Deixa de seguir (o recurso saiu da cena). */
    release(
        resource: GlobalIllumination | Froxels | ShadowMap | LightViewAtlas | CloudLayer,
    ): void {
        this.#adopted.delete(resource);
    }

    private push(): void {
        this.refractionResource.fromRenderer(this.#transport);
        for (const r of this.#adopted) this.pushTo(r);
    }

    private pushTo(
        r: GlobalIllumination | Froxels | ShadowMap | LightViewAtlas | CloudLayer,
    ): void {
        if (r instanceof GlobalIllumination) r.fromRenderer(this.#gi, this.#giOn, this.#transport);
        else if (r instanceof Froxels) r.grid = this.#froxels;
        else if (r instanceof CloudLayer) r.fromRenderer(this.#clouds, this.#transport);
        else if (r instanceof LightViewAtlas)
            r.fromRenderer(this.#shadowLimits.views, this.#shadowLimits.atlasPages);
        else r.fromRenderer(this.#shadowResolution, this.#penumbraSamples);
    }
}
