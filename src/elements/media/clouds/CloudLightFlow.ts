import { inCloudFrame } from './cloudFrame';
import { Froxels } from '../Froxels';
import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import type {
    BindingSource,
    BoundFlow,
    PreparedCompute,
    TransitionContext,
} from '../../../scene/flows/FlowBinding';
import type { Frame, IndirectBufferSpec, TextureViewSpec } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../../scene/flows/Flow';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type SingletonSlot,
    type SlotMap,
} from '../../../scene/flows/slots';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { Sky } from '../../scene/sky/Sky';
import { LightViewAtlas } from '../../scene/LightViewAtlas';
import { CloudLayer } from './CloudLayer';
import {
    CLOUD_SHADOW_SLOT_COUNT,
    CLOUD_SUN_VOLUME_BUDGET,
    CLOUD_SUN_VOLUME_VALID_WORDS,
    CLOUD_WEATHER_SIZE,
} from './schemas';
import {
    cloudAmbientKernel,
    CLOUD_COVERAGE_PAGE_GROUP,
    cloudCoverageAt,
    cloudCoverageAtPoint,
    cloudCoverageKernel,
    cloudCoverageSlots,
    cloudCoverageWeatherKernel,
    cloudOutputs,
    cloudPressureAt,
    cloudPressureAtPoint,
    cloudPanoramaKernel,
    cloudScatterFilterKernel,
    cloudScatterKernel,
    cloudScatterSlots,
    CLOUD_SHADOW_PAGE_GROUP,
    CLOUD_SUN_VOLUME_DRAW_GROUP,
    cloudShadowArgsKernel,
    cloudScatterArgsKernel,
    cloudShadowKernel,
    cloudShadowSlots,
    cloudSunVolumeKernel,
    cloudSunVolumeSlots,
    cloudWeatherKernel,
    cloudWeatherSlots,
} from './shaders';

/** Slots do estágio da luz das nuvens. */
export interface CloudLightSlots extends SlotMap {
    readonly cloud: SingletonSlot<false>;
    readonly sky: SingletonSlot<true>;
    /** O atlas das vistas da luz da cena: o reservatório do mapa visto do sol é uma vista de meio dele (spec 042, R17). */
    readonly lightViewAtlas: SingletonSlot<false>;
    /** O cache de espalhamento por páginas (T023; série por páginas: os registros e as sondas, os carimbos). */
    readonly cloudScatter: ChannelSlot<false>;
    /** O cache filtrado (série por páginas: os carimbos). */
    readonly cloudScatterFiltered: ChannelSlot<false>;
    /** O panorama (série de uma página: o carimbo; T074). */
    readonly cloudPanorama: ChannelSlot<false>;
    /** O estado do tempo (spec 037; R19): a fatia anterior lida no lugar trazido pelo vento, a do quadro escrita. */
    readonly cloudWeather: ChannelSlot<false>;
    /** O atlas do mapa visto do sol, série por páginas (os carimbos e o relógio; R11 revisto). */
    readonly cloudShadow: ChannelSlot<false>;
    /** O registro das páginas do mapa visto do sol, série por páginas. */
    readonly cloudShadowPages: ChannelSlot<false>;
    /** O atlas do mapa de cobertura em níveis, série por páginas (os carimbos e o relógio; R21 rodada 19). */
    readonly cloudCoverage: ChannelSlot<false>;
    /** O registro das páginas do mapa de cobertura, série por páginas. */
    readonly cloudCoveragePages: ChannelSlot<false>;
    /** O atlas do volume de τ até o sol perto da câmera, série por páginas (os carimbos e o relógio; T074). */
    readonly cloudSunVolume: ChannelSlot<false>;
    /** O registro das páginas do volume de τ até o sol, série por páginas. */
    readonly cloudSunVolumePages: ChannelSlot<false>;
}

type Ctx = TransitionContext<CloudLightSlots>;

const compute = (
    id: string,
    shader: PipelineDescriptor['shader'],
    entry: string,
): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader,
    entryPoints: [entry],
});

const AMBIENT = compute('cloud_ambient', cloudAmbientKernel, 'cloud_ambient_main');
/**
 * As partes do mapa visto do sol por páginas (a escolha do quadro; o desenho das escolhidas, por despacho indireto; o fim
 * do registro delas e as provas das demais), sem e com o tempo.
 */
const shadowParts = (weather: boolean): readonly PipelineDescriptor[] => {
    const shader = weather ? cloudShadowKernel.weather : cloudShadowKernel.plain;
    const tag = weather ? ':weather' : '';
    return [
        compute(`cloud_shadow_select${tag}`, shader, 'cloud_shadow_select_main'),
        compute(`cloud_shadow_args${tag}`, cloudShadowArgsKernel, 'cloud_shadow_args_main'),
        compute(`cloud_shadow_draw${tag}`, shader, 'cloud_shadow_draw_main'),
        compute(`cloud_shadow${tag}`, shader, 'cloud_shadow_main'),
    ];
};
/**
 * As partes do mapa de cobertura em níveis (R21 rodada 19; a escolha do quadro e o desenho das páginas) da variante `id`
 * (pelo tempo, pela função de cobertura ou a pronta); sem `shader`, só os ids (para soltar e para achar os pipelines).
 */
const coverageParts = (
    id: string | undefined,
    shader: PipelineDescriptor['shader'] = cloudCoverageKernel,
): readonly PipelineDescriptor[] =>
    id === undefined
        ? []
        : [
              compute(`${id}:select`, shader, 'cloud_coverage_select_main'),
              compute(id, shader, 'cloud_coverage_draw_main'),
          ];
const PANORAMA = compute('cloud_panorama', cloudPanoramaKernel, 'cloud_panorama_main');
/**
 * O volume de τ até o sol perto da câmera (T074): as filas das páginas (32 por invocação), a escolha do quadro (um grupo)
 * e o desenho delas (um grupo por página do orçamento).
 */
const SUN_VOLUME_KEYS = compute(
    'cloud_sun_volume_keys',
    cloudSunVolumeKernel,
    'cloud_sun_volume_keys_main',
);
const SUN_VOLUME_SELECT = compute(
    'cloud_sun_volume_select',
    cloudSunVolumeKernel,
    'cloud_sun_volume_select_main',
);
const SUN_VOLUME_DRAW = compute(
    'cloud_sun_volume',
    cloudSunVolumeKernel,
    'cloud_sun_volume_draw_main',
);
const SCATTER_SELECT = compute(
    'cloud_scatter_select',
    cloudScatterKernel,
    'cloud_scatter_select_main',
);
/** Os argumentos dos despachos indiretos dos caminhos e do filtro, pela escolha do quadro (T074). */
const SCATTER_ARGS = compute(
    'cloud_scatter_args',
    cloudScatterArgsKernel,
    'cloud_scatter_args_main',
);
const SCATTER = compute('cloud_scatter', cloudScatterKernel, 'cloud_scatter_main');
const SCATTER_FILTER = compute(
    'cloud_scatter_filter',
    cloudScatterFilterKernel,
    'cloud_scatter_filter_main',
);

/** Os pipelines fixos do estágio (os que não mudam com o tempo nem com a função de cobertura). */
const LIGHT_PIPELINES = [
    AMBIENT,
    SUN_VOLUME_KEYS,
    SUN_VOLUME_SELECT,
    SUN_VOLUME_DRAW,
    SCATTER_SELECT,
    SCATTER_ARGS,
    SCATTER,
    SCATTER_FILTER,
] as const;

/** Ids dos alvos que o estágio escreve, na ordem das saídas. */
const TARGETS = ['coverage', 'ambient', 'panorama'] as const;
/** Os descritores do reservatório do mapa visto do sol no atlas das vistas da luz da cena (a vista de meio em coluna). */
const COLUMN = ['column', 'columnPages', 'columnWork', 'columnArgs'] as const;

/** As invocações fixas dos passes. */
const WEATHER_TEXELS = CLOUD_WEATHER_SIZE * CLOUD_WEATHER_SIZE;
const SHADOW_FINISH_INVOCATIONS = CLOUD_SHADOW_SLOT_COUNT * CLOUD_SHADOW_PAGE_GROUP.value;
const SUN_VOLUME_DRAW_INVOCATIONS = CLOUD_SUN_VOLUME_BUDGET * CLOUD_SUN_VOLUME_DRAW_GROUP.value;

/** Um kernel do plano: o nome e o pipeline pronto no quadro (buscado a cada `dispatch`). */
interface Kernel {
    readonly id: string;
    pipeline: PreparedCompute | undefined;
}

/**
 * O que o `dispatch` grava, montado quando um evento marca o estágio: os nomes dos kernels de cada passe, os buffers
 * dos despachos indiretos e as invocações que dependem do perfil. Os pipelines não ficam guardados: o motor não avisa
 * quando um perde as fontes ou é trocado, então o `dispatch` os busca pelo nome e confere a prontidão a cada quadro.
 */
interface LightPlan {
    readonly all: readonly Kernel[];
    readonly weather: Kernel | undefined;
    readonly coverageSelect: Kernel;
    readonly coverageDraw: Kernel;
    readonly coverageInvocations: number;
    readonly ambient: Kernel;
    readonly shadow:
        | {
              readonly select: Kernel;
              readonly args: Kernel;
              readonly draw: Kernel;
              readonly finish: Kernel;
              readonly indirect: IndirectBufferSpec;
          }
        | undefined;
    readonly volumeKeys: Kernel;
    readonly volumeSelect: Kernel;
    readonly volumeDraw: Kernel;
    readonly scatterSelect: Kernel;
    readonly scatterArgs: Kernel;
    readonly scatter: Kernel;
    readonly scatterFilter: Kernel;
    readonly scatterIndirect: IndirectBufferSpec;
    readonly panorama: Kernel;
    readonly panoramaTexels: number;
}

/**
 * CloudLightFlow — a luz das nuvens que outros estágios leem (spec 041, R4, R9, R11, R12, R19; fase `shadow`, antes das
 * sondas da GI e da névoa): com o tempo, o estado dele (série da 037) e o vento das nuvens pelo campo de pressão; o mapa
 * de cobertura em níveis por páginas (R21 rodada 19) pelo tempo, pela função de cobertura ou pelos valores globais, as
 * irradiâncias do céu e do chão, o mapa de transmitância visto do sol por páginas (a sombra das nuvens em
 * `light_transmission`) e o panorama das nuvens (o céu coberto em `sky_cover`). Com tudo pronto, liga as contribuições da camada e a
 * leitura de `sky_cover` no ambiente do `Sky`. Sem `Sky`, nada.
 */
export class CloudLightFlow extends Flow<CloudLightSlots, 'idle'> {
    readonly type = 'CloudLightFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        // A névoa é gravada depois deste estágio: ele lê a grade e os meios do quadro anterior (sem série).,
        use.descriptor(Froxels.schema, 'frameParams', { previous: true }),
        use.descriptor(Froxels.schema, 'media', { previous: true }),
    ];
    readonly slots: CloudLightSlots = {
        cloud: slot.singleton(CloudLayer.schema, {
            access: 'write',
            descriptors: ['coverage', 'ambient', 'panorama', 'weatherWind'],
        }),
        sky: slot.singleton(Sky.schema, { optional: true }),
        lightViewAtlas: slot.singleton(LightViewAtlas.schema, {
            access: 'write',
            descriptors: ['column'],
        }),
        ...cloudScatterSlots,
        ...cloudWeatherSlots,
        ...cloudShadowSlots,
        ...cloudCoverageSlots,
        ...cloudSunVolumeSlots,
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    /** O atlas das vistas da luz da cena (o dono do reservatório do mapa visto do sol). */
    private atlas: LightViewAtlas | undefined;
    private views: readonly (TextureViewSpec | undefined)[] = [];
    /** O id da variante do mapa de cobertura preparada (pelo tempo, pela função ou a pronta), ou `undefined`. */
    private coverage: string | undefined;
    /** O pipeline do tempo (pelo módulo composto com a função de pressão), ou `undefined` sem o tempo (R19). */
    private weather: string | undefined;
    /**
     * O kernel do panorama, com os orçamentos do transporte nas constantes (spec 042, T068): o nome leva os valores com
     * que foi preparado.
     */
    private panorama: string | undefined;
    private weatherView: TextureViewSpec | undefined;
    /** As partes do mapa visto do sol preparadas (sem ou com o tempo), ou `undefined`. */
    private shadow: readonly PipelineDescriptor[] | undefined;
    private prepared = false;
    private active = false;
    /**
     * As ligações, os pipelines e o plano do quadro esperam ser refeitos: só os eventos os marcam (a camada ou uma
     * função dela enviadas, um pipeline pronto, os slots); o que ainda não está pronto os mantém marcados.
     */
    private setupDirty = true;
    /** O que o `dispatch` grava (sem ele, nada roda). */
    private plan: LightPlan | undefined;
    /** Os pools dos registros das funções da camada (a cobertura, a pressão). */
    private readonly functionPools = new Set<string>();
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        // A camada enviada (o perfil, o tempo ligado ou desligado), uma função dela (o código tem a revisão no
        // registro), um pool novo ou um recurso que entra ou sai.
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                if (e.payload.resource instanceof CloudLayer) this.setupDirty = true;
            }),
            ctx.events.on('poolWritten', (e) => {
                if (this.functionPools.has(e.schema.name)) this.setupDirty = true;
            }),
            ctx.events.on('poolCreated', () => {
                this.setupDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.setupDirty = true;
            }),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.setupDirty = true;
            },
        };
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: só com um evento.
                        if (this.setupDirty) this.prepare(c);
                    },
                },
                slotsResolved: changed,
                entitiesChanged: changed,
                // A camada redescrita (o perfil mudou o tamanho dos alvos): as saídas privadas são religadas às texturas novas
                // antes de os grupos serem refeitos (o `framePrepare` viria depois, com o grupo já pedindo a vista destruída).
                slotChanged: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.prepare(c);
                    },
                },
                // A camada saiu: os pipelines e as saídas privadas ligadas às texturas dela saem junto (o filtro do
                // cache lê a série, que some com ela — a C2 refaria o grupo com a saída destruída).
                slotLost: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.release(c);
                        this.setupDirty = true;
                    },
                },
                pipelinesCompiled: 'ignore',
                pipelineRejected: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: changed,
            },
        };
    }

    /**
     * A cobertura, as irradiâncias, o mapa visto do sol por páginas, a escolha e os caminhos das páginas do cache, o cache
     * filtrado (as sondas cuja vizinhança caminhou) e o panorama, nesta ordem.
     */
    dispatch(frame: Frame, bound: BoundFlow<CloudLightSlots>): void {
        const plan = this.plan;
        if (!this.active || plan === undefined) return;
        const slots = bound.slots;
        for (const k of plan.all) {
            const p = bound.pipelines.get(k.id);
            if (p?.role !== 'compute' || !p.ready) return;
            k.pipeline = p;
        }
        const one = (label: string, k: Kernel): void => {
            const p = k.pipeline!;
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind);
                pass.dispatch.workgroups(1);
            });
        };
        const many = (label: string, k: Kernel, count: number, group: number): void => {
            const p = k.pipeline!;
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind);
                pass.dispatch.invocations(count, group);
            });
        };
        const indirect = (
            label: string,
            k: Kernel,
            args: IndirectBufferSpec,
            offset: number,
        ): void => {
            const p = k.pipeline!;
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind);
                pass.dispatch.workgroupsIndirect(args, offset);
            });
        };
        // O estado do tempo (um texel por invocação): a série gira (o mapa de cobertura lê a fatia do quadro).
        if (plan.weather !== undefined) {
            many('CloudLightFlow.weather', plan.weather, WEATHER_TEXELS, WORKGROUP_SIZE.value);
            slots.cloudWeather.written();
        }
        // O mapa de cobertura em níveis antes das irradiâncias (depois do tempo, que ele lê): a escolha das páginas do
        // quadro (um grupo) e o desenho delas (o orçamento de grupos, cada um percorre a lista).
        one('CloudLightFlow.coverageSelect', plan.coverageSelect);
        many(
            'CloudLightFlow.coverage',
            plan.coverageDraw,
            plan.coverageInvocations,
            CLOUD_COVERAGE_PAGE_GROUP.value,
        );
        slots.cloudCoverage.written();
        slots.cloudCoveragePages.written();
        // As irradiâncias, um grupo só.
        one('CloudLightFlow.ambient', plan.ambient);
        // O mapa visto do sol por páginas depois das irradiâncias (antes dos caminhos do cache, que o leem): a escolha
        // marca as páginas do quadro (as provas do quadro anterior entram nela) e grava a lista delas; o desenho, por
        // despacho indireto, faz um grupo por linha de cada página da lista; depois, um grupo por página física fecha o
        // registro das desenhadas e prova as demais.
        const shadow = plan.shadow;
        if (shadow !== undefined) {
            const select = shadow.select.pipeline!;
            const selectArgs = shadow.args.pipeline!;
            frame.compute('CloudLightFlow.shadowSelect', (pass) => {
                pass.bind.setPipeline(select.spec);
                select.bindTo(pass.bind);
                pass.dispatch.workgroups(1);
                pass.bind.setPipeline(selectArgs.spec);
                selectArgs.bindTo(pass.bind);
                pass.dispatch.workgroups(1);
            });
            // O desenho: as linhas das páginas da lista que a escolha gravou.
            indirect('CloudLightFlow.shadow', shadow.draw, shadow.indirect, 0);
            many(
                'CloudLightFlow.shadowFinish',
                shadow.finish,
                SHADOW_FINISH_INVOCATIONS,
                CLOUD_SHADOW_PAGE_GROUP.value,
            );
            slots.cloudShadow.written();
            slots.cloudShadowPages.written();
            // O volume de τ até o sol perto da câmera (T074), depois do mapa (o resto da luz o lê) e antes do panorama e da
            // marcha, que o leem: as filas, a escolha das páginas do quadro e o desenho das escolhidas.
            many('CloudLightFlow.sunVolumeKeys', plan.volumeKeys, CLOUD_SUN_VOLUME_VALID_WORDS, 64);
            one('CloudLightFlow.sunVolumeSelect', plan.volumeSelect);
            many(
                'CloudLightFlow.sunVolume',
                plan.volumeDraw,
                SUN_VOLUME_DRAW_INVOCATIONS,
                CLOUD_SUN_VOLUME_DRAW_GROUP.value,
            );
            slots.cloudSunVolume.written();
            slots.cloudSunVolumePages.written();
        }
        // A escolha das páginas do cache (um grupo, e os argumentos dos dois despachos seguintes), os caminhos das
        // escolhidas e o filtro das sondas cuja vizinhança caminhou — os dois por despacho indireto (T074: sem página a
        // caminhar nem marcada, nenhum grupo).
        const scatterSelect = plan.scatterSelect.pipeline!;
        const scatterArgs = plan.scatterArgs.pipeline!;
        frame.compute('CloudLightFlow.scatterSelect', (pass) => {
            pass.bind.setPipeline(scatterSelect.spec);
            scatterSelect.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
            pass.bind.setPipeline(scatterArgs.spec);
            scatterArgs.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
        });
        indirect('CloudLightFlow.scatter', plan.scatter, plan.scatterIndirect, 0);
        indirect('CloudLightFlow.scatterFilter', plan.scatterFilter, plan.scatterIndirect, 16);
        // As páginas do cache e do cache filtrado escritas no quadro (carimbadas na época da série).
        slots.cloudScatter.written();
        slots.cloudScatterFiltered.written();
        // O panorama (a página única carimbada no quadro em que é refeito).
        many('CloudLightFlow.panorama', plan.panorama, plan.panoramaTexels, WORKGROUP_SIZE.value);
        slots.cloudPanorama.written();
        // Os alvos do quadro existem: as contribuições (a sombra, o céu coberto) passam a valer.
        const cloud = slots.cloud.resource as CloudLayer;
        cloud.setActive(true);
        const sky = slots.sky?.resource as Sky | undefined;
        sky?.setCovered(true);
        // A sombra das nuvens no ar: a tabela aérea integra a visibilidade do sol e o fundo, o déficit dela.
        sky?.setShadowed(true);
    }

    /**
     * O plano do quadro: os nomes dos kernels e as contagens; `undefined` sem a cobertura, o mapa visto do sol ou os
     * argumentos do cache.
     */
    private buildPlan(cloud: CloudLayer): LightPlan | undefined {
        const kernel = (id: string): Kernel => ({ id, pipeline: undefined });
        const q = cloud.quality;
        const coverage = coverageParts(this.coverage);
        const parts = this.shadow ?? [];
        const scatterIndirect = this.resources.bufferOf(cloud, 'scatterArgs');
        const shadowIndirect =
            this.atlas === undefined
                ? undefined
                : this.resources.bufferOf(this.atlas, 'columnArgs');
        if (coverage.length < 2 || parts.length < 4 || scatterIndirect?.subkind !== 'indirect')
            return undefined;
        const shadow = {
            select: kernel(parts[0]!.id),
            args: kernel(parts[1]!.id),
            draw: kernel(parts[2]!.id),
            finish: kernel(parts[3]!.id),
        };
        const fixed = {
            coverageSelect: kernel(coverage[0]!.id),
            coverageDraw: kernel(coverage[1]!.id),
            ambient: kernel(AMBIENT.id),
            volumeKeys: kernel(SUN_VOLUME_KEYS.id),
            volumeSelect: kernel(SUN_VOLUME_SELECT.id),
            volumeDraw: kernel(SUN_VOLUME_DRAW.id),
            scatterSelect: kernel(SCATTER_SELECT.id),
            scatterArgs: kernel(SCATTER_ARGS.id),
            scatter: kernel(SCATTER.id),
            scatterFilter: kernel(SCATTER_FILTER.id),
            panorama: kernel(this.panorama ?? PANORAMA.id),
        };
        const weather = this.weather === undefined ? undefined : kernel(this.weather);
        return {
            ...fixed,
            weather,
            all: [
                ...Object.values(fixed),
                ...Object.values(shadow),
                ...(weather === undefined ? [] : [weather]),
            ],
            coverageInvocations: Math.max(1, q.coverage.budget) * CLOUD_COVERAGE_PAGE_GROUP.value,
            shadow:
                shadowIndirect?.subkind === 'indirect'
                    ? { ...shadow, indirect: shadowIndirect }
                    : undefined,
            scatterIndirect,
            panoramaTexels: q.panorama[0] * q.panorama[1],
        };
    }

    override dispose(): void {
        for (const off of this.offs) off();
        this.plan = undefined;
        super.dispose();
    }

    /**
     * Solta os pipelines e as saídas ligadas (a camada ou o céu saiu): nenhum fica esperando o que saiu — o uniforme do
     * céu, as texturas da camada —, e o motor fica pronto; voltando, tudo é preparado de novo.
     */
    private release(c: Ctx): void {
        if (this.prepared) for (const p of LIGHT_PIPELINES) c.release(p.id);
        for (const p of this.shadow ?? []) c.release(p.id);
        this.shadow = undefined;
        for (const p of coverageParts(this.coverage)) c.release(p.id);
        if (this.weather !== undefined) c.release(this.weather);
        if (this.panorama !== undefined) c.release(this.panorama);
        this.panorama = undefined;
        this.coverage = undefined;
        this.weather = undefined;
        this.weatherView = undefined;
        this.prepared = false;
        this.views = [];
        this.active = false;
        this.plan = undefined;
        // Sem a camada, nada tapa o sol no ar: a tabela aérea e o fundo voltam à variante sem a sombra.
        (c.bound.slots.sky?.resource as Sky | undefined)?.setShadowed(false);
    }

    private prepare(c: Ctx): void {
        this.setupDirty = false;
        this.plan = undefined;
        const cloud = c.bound.slots.cloud.resource as CloudLayer;
        const sky = c.bound.slots.sky?.resource as Sky | undefined;
        this.functionPools.clear();
        for (const fn of [cloud.coverageFunction, cloud.pressureFunction]) {
            const schema = fn?.getDescriptors()[0]?.schema;
            if (schema !== undefined) this.functionPools.add(schema.name);
        }
        if (sky === undefined) {
            cloud.setActive(false);
            if (this.prepared || this.coverage !== undefined) this.release(c);
            return;
        }
        this.active = true;
        for (const id of TARGETS) this.resources.ensureAllocated(cloud, id);
        const atlas = c.bound.slots.lightViewAtlas.resource as LightViewAtlas;
        this.atlas = atlas;
        for (const id of COLUMN) this.resources.ensureAllocated(atlas, id);
        this.resources.ensureAllocated(cloud, 'scatter');
        this.resources.ensureAllocated(cloud, 'scatterWork');
        this.resources.ensureAllocated(cloud, 'scatterArgs');
        this.resources.ensureAllocated(cloud, 'scatterFiltered');
        this.resources.ensureAllocated(cloud, 'coveragePages');
        this.resources.ensureAllocated(cloud, 'coverageWork');
        this.resources.ensureAllocated(cloud, 'sunVolume');
        this.resources.ensureAllocated(cloud, 'sunVolumePages');
        this.resources.ensureAllocated(cloud, 'sunVolumeWork');
        const views = [
            ...TARGETS.map((id) => c.bound.slots.cloud.textureViewOf(id)),
            c.bound.slots.lightViewAtlas.textureViewOf('column'),
        ];
        if (views.some((v) => v === undefined)) {
            // Os alvos ainda por alocar: tenta de novo no próximo quadro.
            this.active = false;
            this.setupDirty = true;
            return;
        }
        if (views.some((v, k) => v !== this.views[k])) {
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [cloudOutputs.coverage, views[0]!],
                    [cloudOutputs.ambient, views[1]!],
                    [cloudOutputs.panorama, views[2]!],
                    [cloudOutputs.shadow, views[3]!],
                ]),
            );
            this.views = views;
            if (!this.prepared) {
                for (const p of LIGHT_PIPELINES) c.prepare(inCloudFrame(p));
                this.prepared = true;
            }
        }
        const panorama = `${PANORAMA.id}:${cloud.data.exactLights}.${cloud.data.lightCandidates}`;
        if (panorama !== this.panorama) {
            if (this.panorama !== undefined) c.release(this.panorama);
            this.panorama = panorama;
            c.prepare(
                inCloudFrame({
                    ...PANORAMA,
                    id: panorama,
                    constants: {
                        RAY_EXACT_LIGHTS: cloud.data.exactLights,
                        RAY_LIGHT_CANDIDATES: cloud.data.lightCandidates,
                    },
                }),
            );
        }
        this.syncWeather(c, cloud);
        // O mapa visto do sol pelo vento local das nuvens com o tempo (a escolha do quadro lê o vento que sobra).
        const parts = shadowParts(cloud.weather !== undefined);
        if (this.shadow?.[0]?.id !== parts[0]!.id) {
            for (const p of this.shadow ?? []) c.release(p.id);
            for (const p of parts) c.prepare(inCloudFrame(p));
            this.shadow = parts;
        }
        // O mapa de cobertura pelo tempo (R19), ou composto com a função de cobertura da camada (ou o pronto: os valores
        // globais).
        const composite = cloud.coverageFunction?.composite;
        const weather = cloud.weather !== undefined;
        const id = weather
            ? 'cloud_coverage:weather'
            : composite === undefined
              ? 'cloud_coverage'
              : `cloud_coverage:${composite.module.name}`;
        if (id !== this.coverage) {
            for (const p of coverageParts(this.coverage)) c.release(p.id);
            const shader = weather
                ? cloudCoverageWeatherKernel
                : composite === undefined
                  ? cloudCoverageKernel
                  : bindPoints(
                        cloudCoverageKernel,
                        new Map([[cloudCoverageAtPoint, cloudCoverageAt(composite)]]),
                    );
            for (const p of coverageParts(id, shader)) c.prepare(inCloudFrame(p));
            this.coverage = id;
        }
        // O que o `dispatch` grava (os nomes e as contagens; a prontidão dos kernels é conferida a cada quadro). Sem os
        // argumentos do cache alocados, o estágio segue marcado.
        this.plan = this.buildPlan(cloud);
        if (this.plan === undefined) this.setupDirty = true;
    }

    /**
     * O tempo (R19): com ele, o estado e o vento das nuvens alocados, a saída do vento ligada e o kernel do tempo composto
     * com a função de pressão da camada (ou o pronto: o padrão de sistemas); sem ele, nada (o pipeline solto).
     */
    private syncWeather(c: Ctx, cloud: CloudLayer): void {
        if (cloud.weather === undefined) {
            if (this.weather !== undefined) c.release(this.weather);
            this.weather = undefined;
            this.weatherView = undefined;
            return;
        }
        this.resources.ensureAllocated(cloud, 'weather');
        this.resources.ensureAllocated(cloud, 'weatherWind');
        const view = c.bound.slots.cloud.textureViewOf('weatherWind');
        if (view === undefined) {
            this.setupDirty = true;
            return;
        }
        if (view !== this.weatherView) {
            c.bind(new Map<WgslResource, BindingSource>([[cloudOutputs.weatherWind, view]]));
            this.weatherView = view;
        }
        const composite = cloud.pressureFunction?.composite;
        const id =
            composite === undefined ? 'cloud_weather' : `cloud_weather:${composite.module.name}`;
        if (id === this.weather) return;
        if (this.weather !== undefined) c.release(this.weather);
        const shader =
            composite === undefined
                ? cloudWeatherKernel
                : bindPoints(
                      cloudWeatherKernel,
                      new Map([[cloudPressureAtPoint, cloudPressureAt(composite)]]),
                  );
        c.prepare(inCloudFrame(compute(id, shader, 'cloud_weather_main')));
        this.weather = id;
    }
}
