import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { GpuWordSchema } from '../gpu/compute/schemas';
import {
    SHADOW_MAX_LEVELS,
    SHADOW_PAGE_WORDS,
    lightViewAtlasPages,
    shadowTableWords,
    type ShadowMap,
} from './ShadowMap';
import type { Light } from './Light';

/**
 * Vistas de sombra no máximo (spec 013, R3): o teto constante dos laços da GPU que percorrem as vistas (`SV_MAX_VIEWS`
 * em `shadow_virtual.wgsl`) e o número de faixas do atlas quando nada mais o limita.
 */
export const SHADOW_MAX_VIEWS = 16;

/**
 * Páginas físicas por lado do atlas, no máximo: 64² = 4096 páginas — as que as etapas das livres e da alocação percorrem
 * num quadro (`SP_FREE_CHUNK`, `SP_ALLOCATE_CHUNK`) e o que o índice da página suja num par comporta (12 bits).
 */
export const LIGHT_VIEW_ATLAS_PAGES_MAX = 64;

/**
 * Páginas desenhadas por quadro, no máximo, entre todas as vistas cujo cache segue (a fila das sujas; o resto fica para
 * os quadros seguintes). A vista cujo cache recomeça (a luz mudou de direção, os grupos mudaram) leva todas as que
 * pediu, até o atlas inteiro: não há o que ler de antes.
 */
export const SHADOW_PAGE_BUDGET = 256;

/**
 * Os tipos de vista de uma fonte (spec 042, R17): a mesma pergunta — quanta luz desta fonte chega aqui — com o dado, o
 * produtor e a residência que cada tipo declara. A tabela das vistas, a série por páginas (spec 037), a alocação e o
 * orçamento por quadro são do atlas; o que muda por tipo está aqui, não em outra máquina.
 */
export type ShadowViewKind = 'opaque' | 'mediumColumn' | 'mediumIntervals';

/** O que um tipo de vista declara. */
export interface ShadowViewType {
    /** O dado por texel. */
    readonly texel: string;
    /** Quem produz as páginas. */
    readonly producer: 'rasterization' | 'integration' | 'march';
    /**
     * A residência: `requested` — só as páginas que alguém pediu, tiradas do reservatório comum dos opacos; `window` — a
     * janela inteira em volta da câmera residente, refeita pelo erro medido; `volume` — a janela do volume do meio.
     */
    readonly residency: 'requested' | 'window' | 'volume';
    /** As páginas saem do reservatório dos opacos (`true`) ou de um reservatório do tipo (`false`). */
    readonly shared: boolean;
}

/** Os tipos de vista (R17): o opaco, o meio em coluna (as nuvens) e o meio em intervalos (a água). */
export const SHADOW_VIEW_TYPES: Readonly<Record<ShadowViewKind, ShadowViewType>> = Object.freeze({
    opaque: {
        texel: 'a profundidade do primeiro opaco',
        producer: 'rasterization',
        residency: 'requested',
        shared: true,
    },
    mediumColumn: {
        texel: 'os nós de espessura óptica da coluna',
        producer: 'integration',
        residency: 'window',
        shared: false,
    },
    mediumIntervals: {
        texel: 'a entrada e a saída do meio e o Fresnel',
        producer: 'march',
        residency: 'volume',
        shared: false,
    },
});

/** O reservatório que uma vista de meio declara ao entrar no atlas (as páginas dela não saem do dos opacos). */
export interface ShadowMediumReservoir {
    /** Texels por lado da página física (com a borda). */
    readonly pageStride: number;
    /** Páginas físicas do reservatório. */
    readonly pages: number;
    /** Páginas refeitas por quadro, no máximo. */
    readonly budget: number;
}

/**
 * Uma vista de meio viva no atlas: o tipo, quem a mantém, o reservatório dela e os descritores dele (os buffers e as
 * texturas das páginas, do registro delas e do trabalho do quadro), que o atlas declara e a C2 aloca nele.
 */
export interface ShadowMediumView {
    readonly kind: Exclude<ShadowViewKind, 'opaque'>;
    readonly owner: object;
    readonly reservoir: ShadowMediumReservoir;
    readonly descriptors: readonly GPUDescriptor[];
    /**
     * Quantas luzes direcionais a vista atende, no máximo (um mapa por luz): quem mantém as vistas vivas dá a ela as
     * primeiras da cena, na ordem de entrada — a mesma regra das vistas dos opacos (`LightViewAtlas.mediumLights`).
     */
    readonly directionalLights?: number;
}

/** O que um recurso com vistas de meio declara (as nuvens, a água): quem mantém as vistas vivas as leva ao atlas. */
export interface ShadowMediumSource {
    shadowMediumViews(): readonly Omit<ShadowMediumView, 'owner'>[];
}

/** O recurso declara vistas de meio? */
export function isShadowMediumSource(r: object): r is ShadowMediumSource {
    return typeof (r as Partial<ShadowMediumSource>).shadowMediumViews === 'function';
}

/** O `maxStorageBufferBindingSize` mínimo do WebGPU (o que todo adaptador concede). */
const BINDING_SIZE_FLOOR = 134_217_728;

/** As seções do atlas único e dos pedidos (em palavras). */
export interface LightViewAtlasLayout {
    /** Faixas (vistas no máximo). */
    readonly views: number;
    /** Páginas por lado de um nível na faixa (as do maior mapa vivo). */
    readonly pagesPerLevel: number;
    /** Páginas físicas por lado. */
    readonly atlasPages: number;
    /** Palavras da tabela de uma vista: 4 por página virtual, os níveis todos. */
    readonly stripTableWords: number;
    /** Palavras dos pedidos de uma vista: 2 por página virtual. */
    readonly stripRequestWords: number;
    /** Primeira palavra das páginas físicas no atlas (depois das tabelas de todas as faixas). */
    readonly pagesBase: number;
    /** Palavras do atlas: as tabelas e as páginas físicas. */
    readonly atlasWords: number;
    /** Palavras do buffer dos pedidos. */
    readonly requestWords: number;
}

/** As seções do atlas de `views` faixas de `pagesPerLevel` páginas por nível e `atlasPages`² páginas físicas. */
export function lightViewAtlasLayout(
    views: number,
    pagesPerLevel: number,
    atlasPages: number,
): LightViewAtlasLayout {
    const stripTableWords = shadowTableWords(pagesPerLevel);
    const stripRequestWords = SHADOW_MAX_LEVELS * pagesPerLevel * pagesPerLevel * 2;
    const pagesBase = views * stripTableWords;
    return {
        views,
        pagesPerLevel,
        atlasPages,
        stripTableWords,
        stripRequestWords,
        pagesBase,
        atlasWords: pagesBase + atlasPages * atlasPages * SHADOW_PAGE_WORDS,
        requestWords: views * stripRequestWords,
    };
}

/**
 * A faixa da vista `view`: a primeira palavra da tabela dela no atlas e a dos pedidos dela (a vista `v` começa em
 * `v · faixa`; as faixas não se sobrepõem).
 * @throws RangeError com a vista fora das faixas.
 */
export function shadowViewBases(
    layout: LightViewAtlasLayout,
    view: number,
): { tableBase: number; requestBase: number } {
    if (!(Number.isInteger(view) && view >= 0 && view < layout.views))
        throw new RangeError(`LightViewAtlas: vista ${view} fora das ${layout.views} faixas.`);
    return {
        tableBase: view * layout.stripTableWords,
        requestBase: view * layout.stripRequestWords,
    };
}

/**
 * Páginas físicas por lado do atlas (spec 013, R7): com uma vista, as de antes (`lightViewAtlasPages`: as de um nível, de
 * 16 a 48); com mais vistas vivas a área cresce com elas (o lado, com a raiz), até o teto `ceiling` (o do perfil) e até
 * o maior lado cujo buffer — as tabelas das `views` faixas e as páginas — cabe numa ligação de storage do adaptador
 * (`maxBindingSize`, bytes). O reservatório é comum: o que uma vista não pede fica para as outras.
 */
export function lightViewAtlasPagesFor(o: {
    readonly pagesPerLevel: number;
    readonly liveViews: number;
    readonly views: number;
    readonly ceiling: number;
    readonly maxBindingSize: number;
}): number {
    const one = lightViewAtlasPages(o.pagesPerLevel);
    const wanted = Math.min(o.ceiling, Math.ceil(one * Math.sqrt(Math.max(1, o.liveViews))));
    const tables = o.views * shadowTableWords(o.pagesPerLevel);
    const fit = Math.floor(
        Math.sqrt(Math.max(0, o.maxBindingSize / 4 - tables) / SHADOW_PAGE_WORDS),
    );
    return Math.max(1, Math.min(wanted, fit));
}

/** Opções do `LightViewAtlas`. */
export interface LightViewAtlasOptions {
    /** Faixas: vistas de sombra no máximo (1 a `SHADOW_MAX_VIEWS`). Padrão `SHADOW_MAX_VIEWS`. */
    readonly views?: number;
    /** Teto das páginas físicas por lado (1 a `LIGHT_VIEW_ATLAS_PAGES_MAX`). Padrão `LIGHT_VIEW_ATLAS_PAGES_MAX`. */
    readonly atlasPagesMax?: number;
    /** O `maxStorageBufferBindingSize` do adaptador (bytes). Padrão: o mínimo do WebGPU. */
    readonly maxBindingSize?: number;
    /** Páginas desenhadas por quadro entre as vistas cujo cache segue. Padrão `SHADOW_PAGE_BUDGET`. */
    readonly budget?: number;
}

/** Dado do `LightViewAtlas` (layout de `LightViewAtlas.schema`). */
export interface LightViewAtlasData {
    /** Faixas (vistas no máximo). */
    views: number;
    /** Páginas por lado de um nível na faixa. */
    pagesPerLevel: number;
    /** Páginas físicas por lado. */
    atlasPages: number;
    /** Vistas vivas. */
    live: number;
    /** Palavras da tabela de uma vista. */
    stripTableWords: number;
    /** Palavras dos pedidos de uma vista. */
    stripRequestWords: number;
    /** Primeira palavra das páginas físicas. */
    pagesBase: number;
    /** Páginas desenhadas por quadro entre as vistas cujo cache segue. */
    budget: number;
}

/**
 * O atlas único dos mapas de sombra virtuais da cena (Camada 3; spec 013, R2): as páginas físicas, as tabelas de
 * páginas e os pedidos de todas as vistas de sombra num buffer só. Cada vista (um referencial: a de uma luz direcional;
 * depois, a de uma luz de foco e as seis faces de uma pontual) tem uma faixa da tabela e uma dos pedidos; as páginas
 * físicas são um reservatório comum, repartido pelo que cada vista pede. Um por cena: entra com a primeira luz com
 * sombra por páginas e sai com a última, por evento (`shadowViewsByEvent`).
 *
 * `atlas`: as tabelas (uma faixa por vista, 4 palavras por página virtual, refeitas no lugar a cada quadro) e depois as
 * páginas físicas (`SHADOW_PAGE_WORDS` profundidades cada), série por páginas da spec 037 (o alvo só, com o carimbo de
 * cada página física e a época da C2). `requests`: os pedidos (uma faixa por vista, 2 palavras por página virtual),
 * série de duas fatias. `params`: as faixas e o reservatório, lidos pelo estágio do referencial.
 *
 * As vistas vivas ficam na ordem de entrada, cada uma na faixa livre de menor índice; a que sai libera a faixa (as
 * páginas dela voltam ao reservatório no quadro seguinte: nenhuma tabela viva as segura). O mapa recebe a sua vista
 * (`ShadowMap.data.view`).
 *
 * As vistas têm tipo (spec 042, R17; `SHADOW_VIEW_TYPES`): as dos opacos são as faixas acima; as de meio (as nuvens em
 * coluna, a água em intervalos) entram nas vistas vivas com o reservatório que declaram (`assignMedium`) — as páginas
 * delas não disputam as dos opacos — e o orçamento do quadro é lido daqui por tipo (`frameBudget`).
 */
export class LightViewAtlas extends Entity<LightViewAtlasData> implements Resource {
    /** As faixas e o reservatório (uniform). */
    static readonly schema = new StructSchema(
        'LightViewAtlas',
        {
            views: FieldType.u32,
            pagesPerLevel: FieldType.u32,
            atlasPages: FieldType.u32,
            live: FieldType.u32,
            stripTableWords: FieldType.u32,
            stripRequestWords: FieldType.u32,
            pagesBase: FieldType.u32,
            budget: FieldType.u32,
        },
        { addressSpace: 'uniform' },
    );

    state: ResourceState = ResourceState.Uninitialized;

    private ceiling: number;
    private readonly maxBindingSize: number;
    /** O mapa de cada faixa (`undefined`: livre). */
    private placed: (ShadowMap | undefined)[];
    /**
     * Quantas vezes cada faixa mudou de dono ou de lugar no buffer (o cache dela recomeça); `epoch`: a parte comum a
     * todas, que cresce quando o atlas é refeito (as faixas de um atlas refeito nunca repetem uma geração de antes).
     */
    private generations: number[];
    private epoch = 0;
    /** Quem acompanha os tetos (as vistas vivas da cena: `shadowViewsByEvent`). */
    private limitsListener: (() => void) | undefined;
    /** As vistas de meio vivas (spec 042, R17), na ordem de entrada. */
    private media: ShadowMediumView[] = [];
    /** As luzes dadas a cada dono de vista de meio (as que o reservatório dele atende), na ordem de entrada. */
    private readonly mediumLit = new Map<object, readonly Light[]>();
    private mediumLightsRevision = 0;

    constructor(options: LightViewAtlasOptions = {}) {
        super();
        const views = options.views ?? SHADOW_MAX_VIEWS;
        const ceiling = options.atlasPagesMax ?? LIGHT_VIEW_ATLAS_PAGES_MAX;
        checkLimits(views, ceiling);
        const budget = options.budget ?? SHADOW_PAGE_BUDGET;
        if (!(Number.isInteger(budget) && budget >= 1))
            throw new RangeError(
                `LightViewAtlas: budget ${budget} precisa ser um inteiro positivo.`,
            );
        this.ceiling = ceiling;
        this.maxBindingSize = options.maxBindingSize ?? BINDING_SIZE_FLOOR;
        this.placed = Array.from({ length: views }, () => undefined);
        this.generations = Array.from({ length: views }, () => 0);
        this.data = { ...this.shape(views, 4, 0, 0), budget };
    }

    /**
     * O mapa de cada faixa, pelo índice da vista (`undefined`: faixa livre). O mapa de várias vistas aparece nas faixas
     * seguidas dele, a partir de `map.data.view`.
     */
    get views(): readonly (ShadowMap | undefined)[] {
        return this.placed;
    }

    /** Geração da faixa `view`: muda quando ela ganha outro dono ou o atlas é refeito — o cache dela recomeça. */
    generationOf(view: number): number {
        return this.epoch + (this.generations[view] ?? 0);
    }

    /** As vistas de meio vivas (as nuvens, a água), na ordem de entrada. */
    get mediumViews(): readonly ShadowMediumView[] {
        return this.media;
    }

    /**
     * Põe uma vista de meio nas vistas vivas (spec 042, R17): o tipo, quem a mantém e o reservatório dela. A mesma
     * vista (o mesmo dono e tipo) entra uma vez só; outra declaração dela troca o reservatório.
     * @throws RangeError com um reservatório sem páginas, sem tamanho de página ou sem orçamento.
     */
    assignMedium(
        kind: ShadowMediumView['kind'],
        owner: object,
        reservoir: ShadowMediumReservoir,
        descriptors: readonly GPUDescriptor[] = [],
    ): void {
        for (const [name, value] of Object.entries(reservoir))
            if (!(Number.isInteger(value) && value >= 1))
                throw new RangeError(
                    `LightViewAtlas: ${name} ${value} precisa ser um inteiro positivo.`,
                );
        const view: ShadowMediumView = { kind, owner, reservoir: { ...reservoir }, descriptors };
        const at = this.media.findIndex((v) => v.kind === kind && v.owner === owner);
        const previous = this.getDescriptors();
        if (at < 0) this.media = [...this.media, view];
        else this.media = this.media.map((v, k) => (k === at ? view : v));
        this.redescribeMedia(previous);
    }

    /** Os descritores dos reservatórios de meio mudaram (uma vista entrou, saiu ou trocou os dela): a C2 os realoca. */
    private redescribeMedia(previous: readonly GPUDescriptor[]): void {
        const ids = (list: readonly GPUDescriptor[]): string => list.map((d) => d.id).join(',');
        if (ids(previous) === ids(this.getDescriptors())) return;
        this.redescribe(previous, { ...this.rawData });
    }

    /**
     * Dá às vistas de meio de `owner` as luzes que elas atendem (as da cena, na ordem de entrada, até o que a vista
     * declarou em `directionalLights`).
     */
    assignMediumLights(owner: object, lights: readonly Light[]): void {
        const before = this.mediumLit.get(owner) ?? [];
        if (before.length === lights.length && before.every((l, k) => l === lights[k])) return;
        if (lights.length === 0) this.mediumLit.delete(owner);
        else this.mediumLit.set(owner, [...lights]);
        this.mediumLightsRevision++;
    }

    /** As luzes que as vistas de meio de `owner` atendem, na ordem dos mapas dele. */
    mediumLights(owner: object): readonly Light[] {
        return this.mediumLit.get(owner) ?? [];
    }

    /** Muda quando as luzes de alguma vista de meio mudam (quem as lê refaz o que depende delas). */
    get mediumRevision(): number {
        return this.mediumLightsRevision;
    }

    /** Tira a vista de meio de `owner` das vistas vivas (todas as dele, ou só as do tipo `kind`). */
    releaseMedium(owner: object, kind?: ShadowMediumView['kind']): void {
        if (kind === undefined) this.assignMediumLights(owner, []);
        const previous = this.getDescriptors();
        this.media = this.media.filter(
            (v) => v.owner !== owner || (kind !== undefined && v.kind !== kind),
        );
        this.redescribeMedia(previous);
    }

    /**
     * O orçamento do quadro por tipo de vista (as páginas refeitas, no máximo): o dos opacos, comum às vistas deles, e o
     * que cada vista de meio declarou, somado por tipo.
     */
    frameBudget(): Readonly<Record<ShadowViewKind, number>> {
        const budget = { opaque: this.rawData.budget, mediumColumn: 0, mediumIntervals: 0 };
        for (const v of this.media) budget[v.kind] += v.reservoir.budget;
        return budget;
    }

    /** Passa a avisar `listener` quando os tetos mudam (`limit`); um só ouvinte, o que mantém as vistas vivas da cena. */
    watch(listener: (() => void) | undefined): void {
        this.limitsListener = listener;
    }

    /**
     * Os tetos do atlas (spec 013, R9): as faixas (vistas no máximo) e as páginas físicas por lado. Com outro número de
     * faixas, todas as vistas saem (as bases mudam e o atlas é refeito) e quem mantém as vistas vivas as repõe na ordem
     * de entrada, até o teto novo; com outro teto de páginas, o reservatório é ajustado.
     * @throws RangeError com um teto fora da faixa.
     */
    limit(limits: { readonly views: number; readonly atlasPagesMax: number }): void {
        const now = this.rawData;
        if (limits.views === now.views && limits.atlasPagesMax === this.ceiling) return;
        checkLimits(limits.views, limits.atlasPagesMax);
        this.ceiling = limits.atlasPagesMax;
        if (limits.views !== now.views) {
            for (const map of this.placed) map?.place(undefined, 0);
            this.placed = Array.from({ length: limits.views }, () => undefined);
            this.generations = Array.from({ length: limits.views }, () => 0);
            this.epoch += 1 << 20;
            this.redescribe(this.getDescriptors(), {
                ...this.shape(limits.views, now.pagesPerLevel, 0, 0),
                budget: now.budget,
            });
        } else {
            this.fit(true);
        }
        this.limitsListener?.();
    }

    /** Os tetos do `Renderer` (o perfil e os ajustes dele): `limit`. */
    fromRenderer(views: number, atlasPages: number): void {
        this.limit({ views, atlasPagesMax: atlasPages });
    }

    /**
     * Põe o mapa nas vistas vivas e lhe dá a vista: as faixas dele (uma por vista do mapa: 6 na luz pontual) são
     * seguidas, a partir da livre de menor índice onde cabem. Havendo faixas livres bastantes mas espalhadas, as vistas
     * vivas são reagrupadas (o cache das que mudam de faixa recomeça). Devolve `false` sem faixas livres bastantes (o
     * mapa fica sem vista: a luz dele não tem sombra).
     */
    assign(map: ShadowMap): boolean {
        if (this.placed.includes(map)) return true;
        const count = map.views.length;
        const free = this.placed.filter((m) => m === undefined).length;
        if (count > free) return false;
        let first = this.runOf(count);
        if (first < 0) {
            // As vistas vivas juntas no começo, na ordem das faixas: sobra um trecho seguido no fim.
            const order = [...new Set(this.placed.filter((m): m is ShadowMap => m !== undefined))];
            this.placed.fill(undefined);
            let next = 0;
            for (const other of order) {
                if (other.data.view !== next) this.bump(next, other.views.length);
                this.placed.fill(other, next, next + other.views.length);
                other.place(this, next);
                next += other.views.length;
            }
            first = next;
        }
        this.placed.fill(map, first, first + count);
        this.bump(first, count);
        map.place(this, first);
        this.fit();
        return true;
    }

    /** A primeira faixa de um trecho de `count` faixas livres seguidas (−1: não há). */
    private runOf(count: number): number {
        let run = 0;
        for (let v = 0; v < this.placed.length; v++) {
            run = this.placed[v] === undefined ? run + 1 : 0;
            if (run === count) return v - count + 1;
        }
        return -1;
    }

    /** As faixas de `first` a `first + count` mudam de dono: outra geração. */
    private bump(first: number, count: number): void {
        for (let v = first; v < first + count; v++)
            this.generations[v] = (this.generations[v] ?? 0) + 1;
    }

    /** Tira o mapa das vistas vivas: as faixas dele ficam livres. */
    release(map: ShadowMap): void {
        if (!this.placed.includes(map)) return;
        for (let v = 0; v < this.placed.length; v++)
            if (this.placed[v] === map) this.placed[v] = undefined;
        map.place(undefined, 0);
        this.fit();
    }

    /**
     * Ajusta as faixas (as páginas por nível do maior mapa vivo) e o reservatório (pelas vistas vivas, o teto e o
     * adaptador; com as mesmas faixas, ele não encolhe quando uma vista sai). Mudados, a C2 realoca o atlas e os pedidos,
     * e o cache de todas as vistas recomeça. Chamado na entrada e
     * na saída de uma vista e pelo mapa que muda de tamanho; `shrink`: o teto de páginas baixou (o reservatório encolhe).
     */
    fit(shrink = false): void {
        const views = this.placed.filter((m): m is ShadowMap => m !== undefined);
        // Os mapas vivos (o de várias vistas ocupa várias faixas).
        const maps = [...new Set(views)];
        const now = this.rawData;
        const pagesPerLevel =
            maps.length === 0
                ? now.pagesPerLevel
                : Math.max(...maps.map((m) => m.data.pagesPerLevel));
        const shaped = this.shape(now.views, pagesPerLevel, maps.length, views.length);
        // Com as mesmas faixas o reservatório só cresce: a vista que sai não realoca o atlas (o cache das outras segue).
        const keep =
            !shrink && pagesPerLevel === now.pagesPerLevel && shaped.atlasPages < now.atlasPages;
        const next = {
            ...(keep ? { ...shaped, atlasPages: now.atlasPages } : shaped),
            budget: now.budget,
        };
        if (next.pagesPerLevel === now.pagesPerLevel && next.atlasPages === now.atlasPages) {
            if (next.live !== now.live) this.data.live = next.live;
            return;
        }
        this.epoch += 1 << 20;
        this.redescribe(this.getDescriptors(), next);
    }

    /**
     * O dado das faixas para `pagesPerLevel`, `maps` mapas vivos e `live` vistas vivas. O reservatório cresce com os
     * mapas, não com as vistas: as seis faces de uma pontual repartem o que a câmera vê dela.
     */
    private shape(
        views: number,
        pagesPerLevel: number,
        maps: number,
        live: number,
    ): Omit<LightViewAtlasData, 'budget'> {
        // Sem vista opaca viva (o atlas só com vistas de meio: uma cena só de nuvens), uma página: o reservatório dos
        // opacos cresce quando a primeira luz com sombra entra.
        const atlasPages =
            maps === 0
                ? 1
                : lightViewAtlasPagesFor({
                      pagesPerLevel,
                      liveViews: maps,
                      views,
                      ceiling: this.ceiling,
                      maxBindingSize: this.maxBindingSize,
                  });
        const layout = lightViewAtlasLayout(views, pagesPerLevel, atlasPages);
        return {
            views,
            pagesPerLevel,
            atlasPages,
            live,
            stripTableWords: layout.stripTableWords,
            stripRequestWords: layout.stripRequestWords,
            pagesBase: layout.pagesBase,
        };
    }

    /**
     * Os parâmetros (a CPU envia a cada mutação), o atlas (série por páginas), os pedidos (série de duas fatias) e os
     * reservatórios das vistas de meio vivas.
     */
    getDescriptors(): readonly GPUDescriptor[] {
        const { views, pagesPerLevel, atlasPages } = this.rawData;
        const layout = lightViewAtlasLayout(views, pagesPerLevel, atlasPages);
        return [
            { id: 'params', role: 'uniform', schema: LightViewAtlas.schema },
            {
                id: 'atlas',
                role: 'storage-rw',
                schema: GpuWordSchema,
                count: layout.atlasWords,
                upload: 'never',
                // Série por páginas (034, T060a): o alvo só, o tempo guardado por página física (o carimbo e a época da
                // C2); só as páginas sujas são redesenhadas, as demais seguem onde estão. As tabelas, antes delas.
                history: {
                    depth: 1,
                    pages: { record: SHADOW_PAGE_WORDS * 4, offset: layout.pagesBase * 4 },
                },
            },
            {
                id: 'requests',
                role: 'storage-rw',
                schema: GpuWordSchema,
                // Duas palavras por página virtual: a faixa de profundidade dos pontos que a pediram.
                count: layout.requestWords,
                upload: 'never',
                history: { depth: 2 },
            },
            // Os reservatórios das vistas de meio (spec 042, R17), cada um com a forma que a vista declarou: não mudam
            // quando as faixas dos opacos mudam.
            ...this.media.flatMap((v) => v.descriptors),
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}

/** @throws RangeError com as faixas ou o teto de páginas fora da faixa. */
function checkLimits(views: number, atlasPagesMax: number): void {
    if (!(Number.isInteger(views) && views >= 1 && views <= SHADOW_MAX_VIEWS))
        throw new RangeError(`LightViewAtlas: views ${views} fora de 1–${SHADOW_MAX_VIEWS}.`);
    if (
        !(
            Number.isInteger(atlasPagesMax)
            && atlasPagesMax >= 1
            && atlasPagesMax <= LIGHT_VIEW_ATLAS_PAGES_MAX
        )
    )
        throw new RangeError(
            `LightViewAtlas: atlasPagesMax ${atlasPagesMax} fora de 1–${LIGHT_VIEW_ATLAS_PAGES_MAX}.`,
        );
}
