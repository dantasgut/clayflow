import type { DirectionalLight } from '../../scene/DirectionalLight';
import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { Frame, TextureViewSpec } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { AnyBufferSpec } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../../scene/flows/Flow';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type TextureSlot,
} from '../../../scene/flows/slots';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import type { World } from '../../../scene/world/World';
import { Camera } from '../../scene/Camera';
import { Light } from '../../scene/Light';
import { Sky } from '../../scene/sky/Sky';
import { CloudLayer, cloudPhaseParams, cloudPhaseTruncation } from './CloudLayer';
import {
    CLOUD_DETAIL_SIZE,
    CLOUD_EROSION,
    CLOUD_OCTAVES,
    cloudCoverageLevels,
    CLOUD_SHADOW_TOLERANCE,
    CLOUD_SCATTER_EXTENT,
    CLOUD_SCATTER_NEAR,
    CLOUD_SCATTER_PRIOR,
    CLOUD_SCATTER_SNAP,
    CLOUD_SCATTER_SUN_MEMORY,
    CLOUD_SCATTER_VIEW_MEMORY,
    CLOUD_SCATTER_WINDOW,
    CLOUD_SHAPE_SIZE,
    CLOUD_SUN_VOLUME_BUDGET,
    CLOUD_SUN_VOLUME_CELL,
    CLOUD_SUN_VOLUME_MAX_SPACING,
    CLOUD_SUN_VOLUME_PAGE,
    CLOUD_SUN_VOLUME_PAGES,
    CLOUD_EARTH_OMEGA,
    CLOUD_WEATHER_FREE_DRAG,
    CLOUD_WEATHER_SIZE,
    CLOUD_WEATHER_STENCIL,
    CloudSchema,
} from './schemas';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import {
    cloudFrameKernel,
    cloudHistorySlots,
    cloudWeatherSlots,
    cloudNoiseKernel,
    cloudOutputs,
    cloudShapeAt,
    cloudShapeAtPoint,
} from './shaders';

/** Slots do estágio dos volumes e do uniforme das nuvens. */
export interface CloudNoiseSlots extends SlotMap {
    /** A camada de nuvens (uma por cena). */
    readonly cloud: SingletonSlot<false>;
    /** O céu (o planeta, o sol). */
    readonly sky: SingletonSlot<true>;
    /** A câmera ativa e as matrizes das câmeras. */
    readonly camera: SingletonSlot<true>;
    readonly cameras: PoolSlot<true>;
    /** A série da marcha (a validade do histórico do quadro). */
    readonly cloudMarch: ChannelSlot<false>;
    /** A profundidade da cena (a altura da tela: a pegada do pixel no mapa visto do sol; T074). */
    readonly sceneDepth: TextureSlot<true>;
    /** A série do estado do tempo (a validade dele; R19). */
    readonly cloudWeather: ChannelSlot<false>;
}

type Ctx = TransitionContext<CloudNoiseSlots>;

/** Hash FNV-1a de 32 bits de um texto. */
function fnv1a(text: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return h >>> 0;
}

/** Tempo (s) da evolução da forma com uma função de cobertura (ela pode variar no tempo; o mapa é medido pelas provas). */
const CLOUD_SHADOW_COVERAGE_EVOLUTION = 600;

/** O kernel do uniforme do quadro e os bytes do registro. */
const FRAME_PIPELINE = 'cloud_frame';
const FRAME_BYTES = CloudSchema.stride;
/** As invocações dos volumes de ruído (um texel cada). */
const SHAPE_TEXELS = CLOUD_SHAPE_SIZE ** 3;
const DETAIL_TEXELS = CLOUD_DETAIL_SIZE ** 3;

/**
 * CloudNoiseFlow — o uniforme das nuvens do quadro e os volumes de ruído (spec 041, R3, R6; fase `transform`, depois da
 * câmera e do céu). Nada é calculado na CPU por quadro (spec 042): quando a `CloudLayer`, o `Sky` ou uma função da
 * camada mudam, o estágio escreve em `params` o que vem da cena (a casca, a fase pelo diâmetro, o vento, o sol como foi
 * dado, a qualidade, as assinaturas do conteúdo, a validade dos históricos); a cada quadro o kernel `cloud_frame.wgsl`
 * acrescenta o tempo (os deslocamentos do vento), a câmera ativa (o quadrado de cobertura, o pivô do mapa visto do sol,
 * a grade do cache) e a base do sol, e o registro é copiado para o uniforme que os shaders leem. Quando a função de
 * forma (o código ou os valores) muda, refaz os volumes de forma e de detalhe na GPU, inteiros num quadro. Sem
 * `CloudLayer`, nada; sem `Sky` ou sem câmera, nada.
 */
export class CloudNoiseFlow extends Flow<CloudNoiseSlots, 'idle'> {
    readonly type = 'CloudNoiseFlow';
    readonly slots: CloudNoiseSlots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    override readonly pipelines: readonly PipelineDescriptor[] = [
        {
            id: FRAME_PIPELINE,
            role: 'compute',
            shader: cloudFrameKernel,
            entryPoints: ['cloud_frame_main'],
        },
    ];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly world: World;
    private views: readonly (TextureViewSpec | undefined)[] = [];
    /** O pipeline dos volumes (pelo módulo composto com a função de forma) e a chave dos volumes já feitos. */
    private pipeline: string | undefined;
    private detailPipeline: string | undefined;
    private built = '';
    private wanted = '';
    private active = false;
    /**
     * O que vem da cena espera escrita: só os eventos o marcam (a camada, o céu ou uma função enviados, um recurso que
     * entra ou sai, os slots) — e a validade dos históricos ou a altura da tela mudadas, vistas por comparação.
     */
    private inputsDirty = true;
    /** O que foi escrito: o texto do registro, a validade dos históricos e a altura da tela. */
    private written = '';
    private writtenValid = false;
    private writtenWeatherValid = false;
    private writtenHeight: number | undefined;
    /** Os pools dos registros das funções da camada (a forma, a cobertura, a pressão). */
    private readonly functionPools = new Set<string>();
    /** O registro do quadro (escrito pelo kernel) e o uniforme para onde ele é copiado. */
    private frame: AnyBufferSpec | undefined;
    private target: AnyBufferSpec | undefined;
    /** O uniforme dos shaders que já recebeu o que vem da cena (antes do primeiro registro do kernel). */
    private seeded: AnyBufferSpec | undefined;
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];

    /** `targets`: o schema dos alvos do quadro (`FrameTargets`), de onde vem a profundidade da cena (a altura da tela). */
    constructor(ctx: FlowContext, targets: StructSchema) {
        super();
        this.resources = ctx.resources;
        this.world = ctx.world;
        this.slots = {
            cloud: slot.singleton(CloudLayer.schema, {
                access: 'write',
                descriptors: ['shape', 'detail', 'frameParams'],
            }),
            sky: slot.singleton(Sky.schema, { optional: true }),
            camera: slot.singleton(Camera.schema, { optional: true }),
            cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
            cloudMarch: cloudHistorySlots.cloudMarch,
            cloudWeather: cloudWeatherSlots.cloudWeather,
            sceneDepth: slot.texture(targets, 'depth', { optional: true }),
        };
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (r instanceof CloudLayer || r instanceof Sky) this.inputsDirty = true;
            }),
            ctx.events.on('poolWritten', (e) => {
                // Uma função da camada, ou as luzes: a direção nova do sol entra aqui no mesmo quadro.
                if (e.schema.name === Light.schema.name || this.functionPools.has(e.schema.name))
                    this.inputsDirty = true;
            }),
            // Um pool novo (o registro de uma função com outros parâmetros).
            ctx.events.on('poolCreated', () => {
                this.inputsDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.inputsDirty = true;
            }),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.inputsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: o que vem da cena só com um evento; a validade dos históricos e a altura da
                        // tela, por comparação.
                        const slots = c.bound.slots;
                        if (
                            (slots.cloudMarch.age(1) === 1) !== this.writtenValid
                            || (slots.cloudWeather.age(1) === 1) !== this.writtenWeatherValid
                            || slots.sceneDepth?.texture.height !== this.writtenHeight
                        )
                            this.inputsDirty = true;
                        if (this.inputsDirty) this.syncInputs(c);
                    },
                },
                slotsResolved: changed,
                entitiesChanged: changed,
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                pipelineRejected: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: changed,
            },
        };
    }

    /** Solta as escutas. */
    override dispose(): void {
        for (const off of this.offs) off();
        super.dispose();
    }

    /** O uniforme do quadro (o kernel e a cópia) e, quando a forma mudou, os volumes. */
    dispatch(frame: Frame, bound: BoundFlow<CloudNoiseSlots>): void {
        const out = this.frame;
        const target = this.target;
        if (!this.active || out === undefined || target === undefined) return;
        const k = bound.pipelines.get(FRAME_PIPELINE);
        if (k?.role !== 'compute' || !k.ready) return;
        frame.compute('CloudNoiseFlow.frame', (pass) => {
            pass.bind.setPipeline(k.spec);
            k.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
        });
        frame.copy(out, target, FRAME_BYTES);
        if (this.pipeline === undefined || this.detailPipeline === undefined) return;
        if (this.built === this.wanted) return;
        const p = bound.pipelines.get(this.pipeline);
        if (p?.role !== 'compute' || !p.ready) return;
        frame.compute('CloudNoiseFlow.volumes', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(SHAPE_TEXELS, WORKGROUP_SIZE.value);
        });
        const d = bound.pipelines.get(this.detailPipeline);
        if (d?.role !== 'compute' || !d.ready) return;
        frame.compute('CloudNoiseFlow.detail', (pass) => {
            pass.bind.setPipeline(d.spec);
            d.bindTo(pass.bind);
            pass.dispatch.invocations(DETAIL_TEXELS, WORKGROUP_SIZE.value);
        });
        this.built = this.wanted;
    }

    /**
     * O que vem da cena, quando um evento o marca: os volumes ligados, o kernel da forma e o registro `params`.
     */
    private syncInputs(c: Ctx): void {
        this.inputsDirty = false;
        const cloud = c.bound.slots.cloud.resource as CloudLayer;
        const sky = c.bound.slots.sky?.resource as Sky | undefined;
        // A câmera ativa é do uniform dela (`active_camera`): o estágio só vê se há uma.
        this.active = sky !== undefined && c.bound.slots.camera !== undefined;
        if (!this.active || sky === undefined) return;
        for (const id of ['shape', 'detail']) this.resources.ensureAllocated(cloud, id);
        const views = (['shape', 'detail'] as const).map((id) =>
            c.bound.slots.cloud.textureViewOf(id),
        );
        this.frame = this.resources.bufferOf(cloud, 'frame');
        this.target = this.resources.bufferOf(cloud, 'frameParams');
        if (views.some((v) => v === undefined) || this.target === undefined) {
            // Os volumes ou o uniforme ainda por alocar: tenta de novo no próximo quadro.
            this.active = false;
            this.inputsDirty = true;
            return;
        }
        if (views.some((v, k) => v !== this.views[k])) {
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [cloudOutputs.shape, views[0]!],
                    [cloudOutputs.detail, views[1]!],
                ]),
            );
            this.views = views;
            this.built = '';
        }
        this.syncShape(c, cloud);
        this.writeParams(c, cloud, sky);
    }

    /** O kernel composto com a função de forma (um por módulo dela) e a chave dos volumes (o módulo e os valores). */
    private syncShape(c: Ctx, cloud: CloudLayer): void {
        const fn = cloud.shapeFunction;
        const composite = fn.composite;
        if (composite === undefined) return;
        const id = `cloud_noise:${composite.module.name}`;
        if (id !== this.pipeline) {
            if (this.pipeline !== undefined) {
                c.release(this.pipeline);
                if (this.detailPipeline !== undefined) c.release(this.detailPipeline);
            }
            const shader = bindPoints(
                cloudNoiseKernel,
                new Map([[cloudShapeAtPoint, cloudShapeAt(composite)]]),
            );
            const kernel = (pid: string, entry: string): PipelineDescriptor => ({
                id: pid,
                role: 'compute',
                shader,
                entryPoints: [entry],
            });
            const detail = `${id}:detail`;
            c.prepare(kernel(id, 'cloud_noise_shape_main'));
            c.prepare(kernel(detail, 'cloud_noise_detail_main'));
            this.pipeline = id;
            this.detailPipeline = detail;
        }
        this.wanted = `${id}|${JSON.stringify(fn.data)}`;
    }

    /**
     * O que vem da cena no uniforme (`params`): os campos do quadro ficam com o que o kernel precisa para montá-los (o
     * vento em `wind.zw`, os períodos em `shape.w` e `detail.w`, o vento da bigorna em `anvil.xy`, o sol como foi dado em
     * `sunDir`) e o resto zerado. Escrito só quando muda — a escrita envia a camada, e o envio marca o estágio de novo.
     */
    private writeParams(c: Ctx, cloud: CloudLayer, sky: Sky): void {
        const d = cloud.data;
        const q = d.quality;
        const s = sky.data;
        const groundRadius = ((s.radii[0] ?? 6360) + (s.radii[3] ?? 0.2)) * 1000;
        // Com o tempo, a casca vai à tropopausa (a torre do cúmulo-nimbo) e o topo do tempo bom é uma fração dela.
        const shellTop = cloud.shellTop;
        const thickness = shellTop - d.base;
        const speed = Math.hypot(d.wind[0]!, d.wind[1]!);
        const windDir = speed > 1e-9 ? [d.wind[0]! / speed, d.wind[1]! / speed] : [1, 0];
        const coveragePages = this.coveragePagesParams(cloud);
        const shadowMap = this.shadowMapParams(cloud, sky, groundRadius, speed);
        const valid = c.bound.slots.cloudMarch.age(1) === 1;
        const weatherValid = c.bound.slots.cloudWeather.age(1) === 1;
        const height = c.bound.slots.sceneDepth?.texture.height;
        this.writtenValid = valid;
        this.writtenWeatherValid = weatherValid;
        this.writtenHeight = height;
        this.functionPools.clear();
        const shapeSlot = this.functionSlot(cloud, cloud.shapeFunction);
        const coverageSlot =
            cloud.coverageFunction === undefined
                ? 0
                : this.functionSlot(cloud, cloud.coverageFunction);
        const weather = this.weatherParams(cloud, thickness, weatherValid);
        const sunVolume = this.sunVolumeParams(cloud, thickness, shadowMap.signature);
        const shear = d.weather?.shear ?? 1;
        const record: Record<string, number[]> = {
            shell: [groundRadius, d.base, shellTop, thickness],
            layer: [d.coverage, d.type, d.density, d.albedo],
            phase: cloudPhaseParams(d.dropletDiameter),
            octaves: [q.octaves, CLOUD_OCTAVES.a, CLOUD_OCTAVES.b, CLOUD_OCTAVES.c],
            // Do kernel: o deslocamento do vento (xyz); daqui, o período.
            shape: [0, 0, 0, d.shapeScale],
            detail: [0, 0, 0, d.detailScale],
            wind: [windDir[0]!, windDir[1]!, d.wind[0]!, d.wind[1]!],
            // Do kernel: a câmera no referencial das nuvens (xy) e o tempo (w).
            coverageMap: [0, 0, q.coverageExtent, 0],
            // Do kernel: o deslocamento da cobertura (xy).
            coverageOffset: [0, 0, q.coverage.texel, 0],
            coveragePages,
            // Do kernel: o pivô, a base e a câmera no plano; daqui, o sol como foi dado.
            sunFrame: [0, 0, 0, 0],
            sunRight: [0, 0, 0, 0],
            sunUp: [0, 0, 0, 0],
            // Do kernel: a direção para a luz das nuvens e a iluminância dela, lidas da luz pelo slot (spec 042, T089).
            sunDir: [0, 0, 0, 0],
            sunLux: [0, 0, 0, 0],
            sunLight: [this.lightSlot(cloud, sky), 0, 0, 0],
            sunMap: shadowMap.map,
            // Do kernel: a célula do pivô (zw).
            sunPages: [shadowMap.budget, shadowMap.signature, 0, 0],
            // Do kernel: o quadro do relógio (z).
            // As luzes do pool quando há na cena outra fonte acesa além da luz da camada — 0 sem nenhuma: a marcha só
            // paga pela luz delas quando existem (spec 042, T064).
            march: [q.steps, q.lightSteps, 0, this.otherLights(cloud, sky)],
            flags: [
                valid ? 1 : 0,
                shapeSlot,
                coverageSlot,
                cloud.coverageFunction === undefined && d.weather === undefined ? 0 : 1,
            ],
            // Do kernel: a duração do quadro (x). A altura da tela (px): a pegada do pixel na escolha do mapa visto do
            // sol (0 sem a profundidade).
            timing: [0, q.panoramaSteps, q.marchScale, height ?? 0],
            eye: [0, 0, 0, 0],
            // Do kernel: o centro da grade do cache de espalhamento (xy).
            scatterGrid: [
                0,
                0,
                CLOUD_SCATTER_NEAR,
                Math.asinh(CLOUD_SCATTER_EXTENT / CLOUD_SCATTER_NEAR),
            ],
            scatterParams: [
                CLOUD_SCATTER_PRIOR,
                CLOUD_SCATTER_WINDOW,
                // O cache é série por páginas: as páginas que valem são as carimbadas na época (o shader).
                1,
                CLOUD_SCATTER_SNAP,
            ],
            phaseCut: cloudPhaseTruncation(d.dropletDiameter),
            // Do kernel: o quadro do relógio (z).
            scatterWork: [
                q.scatter.budget,
                q.scatter.collisions,
                0,
                this.scatterSignature(cloud, sky, shadowMap.signature),
            ],
            scatterSize: [...q.scatter.size, q.scatter.motion],
            // Do kernel: o centro da grade no referencial das nuvens (zw).
            scatterMemory: [CLOUD_SCATTER_SUN_MEMORY, CLOUD_SCATTER_VIEW_MEMORY, 0, 0],
            ...weather,
            // Do kernel: o deslocamento da bigorna (zw); daqui, o vento da alta troposfera.
            anvil: [shear * d.wind[0]!, shear * d.wind[1]!, 0, 0],
            ...sunVolume,
        };
        const text = JSON.stringify(record);
        if (text === this.written) return;
        this.written = text;
        d.params = [record];
        // Na GPU já neste quadro (o envio da camada é do quadro seguinte): a entrada do kernel.
        const bytes = CloudSchema.pack(record);
        this.resources.writeNow(cloud, 'params', bytes);
        // O uniforme dos shaders só antes do primeiro registro do kernel (sem isso, zerado): depois, quem lê antes deste
        // estágio no quadro (a tabela aérea do céu) segue com o registro do quadro anterior, inteiro.
        if (this.target !== this.seeded) {
            this.seeded = this.target;
            this.resources.writeNow(cloud, 'frameParams', bytes);
        }
    }

    /**
     * O volume de τ até o sol perto da câmera no uniforme (T074; `cloud_sun_volume_grid.wgsl`): o lado da célula no plano
     * (0 com o tempo — a casca até a tropopausa daria células de ~150 m na altura, que erram mais que o cone — ou com a
     * casca acima de `CLOUD_SUN_VOLUME_MAX_SPACING` por célula), o trecho que cada nó integra (o cone de `lightSteps`
     * trechos menos a primeira amostra), o ponto do cone onde a leitura entra (o fim da primeira amostra) e o tempo da
     * evolução da cobertura (a função de cobertura recebe o tempo: 600 s, como o mapa visto do sol; 0 sem ela); a página
     * da câmera no referencial das nuvens (x, z; i32), o orçamento e a assinatura (o conteúdo do mapa visto do sol e os
     * passos de luz).
     */
    private sunVolumeParams(
        cloud: CloudLayer,
        thickness: number,
        shadow: number,
    ): Record<'sunVolume' | 'sunVolumeGrid', number[]> {
        const d = cloud.data;
        const layers = CLOUD_SUN_VOLUME_PAGES[1] * CLOUD_SUN_VOLUME_PAGE;
        const on = d.weather === undefined && thickness / layers <= CLOUD_SUN_VOLUME_MAX_SPACING;
        const steps = Math.min(d.quality.lightSteps, 6);
        const base = thickness / 48;
        const length = base * (1.5 ** steps - 1) - 0.5 * base;
        return {
            sunVolume: [
                on ? CLOUD_SUN_VOLUME_CELL : 0,
                length,
                0.5 * base,
                cloud.coverageFunction === undefined ? 0 : CLOUD_SHADOW_COVERAGE_EVOLUTION,
            ],
            sunVolumeGrid: [
                // Do kernel: a página da câmera no nível 0 (xy).
                0,
                0,
                CLOUD_SUN_VOLUME_BUDGET,
                fnv1a(JSON.stringify([shadow, steps, CLOUD_SUN_VOLUME_CELL])),
            ],
        };
    }

    /**
     * A assinatura do que as sondas do cache de espalhamento e o panorama guardam além do sol, do vento, da câmera e do
     * tempo (T074; FNV-1a): o conteúdo do mapa visto do sol, a luz das gotículas (o albedo, o diâmetro), a qualidade e a
     * atmosfera sem a direção do sol. Outra assinatura, a página caminha e o panorama é refeito.
     */
    /** A luz direcional das nuvens: a que a camada indica, ou o sol do céu. */
    private lightOf(cloud: CloudLayer, sky: Sky): DirectionalLight {
        return cloud.light ?? sky.sun;
    }

    /** O slot da luz direcional das nuvens no pool `Light` (`NONE` fora da cena). */
    private lightSlot(cloud: CloudLayer, sky: Sky): number {
        const id = this.world.entityIdOfResource(this.lightOf(cloud, sky));
        const slotOf =
            id === undefined ? undefined : this.resources.poolSlotOf(Light.schema.name, id);
        return slotOf ?? NONE.value;
    }

    /**
     * Os slots usados do pool `Light` quando a cena tem ao menos uma fonte acesa além da luz da camada (as locais e as
     * outras direcionais); 0 sem nenhuma.
     */
    private otherLights(cloud: CloudLayer, sky: Sky): number {
        const own = this.lightOf(cloud, sky);
        for (const id of this.world.queryBySchemaName(Light.schema.name))
            for (const r of this.world.resourcesOf(id))
                if (r instanceof Light && r !== own && r.data.intensity > 0)
                    return this.resources.poolCount(Light.schema.name);
        return 0;
    }

    private scatterSignature(cloud: CloudLayer, sky: Sky, shadow: number): number {
        const d = cloud.data;
        const s = sky.data;
        return fnv1a(
            JSON.stringify([
                shadow,
                d.albedo,
                d.dropletDiameter,
                d.quality,
                this.lightOf(cloud, sky).data.color,
                this.lightOf(cloud, sky).data.intensity,
                s.rayleigh,
                s.mie,
                s.ozone,
                s.ground,
                s.night,
                s.haze,
            ]),
        );
    }

    /**
     * O mapa visto do sol por páginas (R11 revisto): o texel do nível 0, a tolerância, o tempo em que a evolução da forma
     * muda a transmitância de 1/e (a deriva do detalhe pelo vento — um texel do volume de detalhe a 0,1·|vento|, a
     * erosão de 35 % —, o tempo de formação com o tempo, 600 s com uma função de cobertura, que pode variar no tempo; 0
     * sem evolução) e o vento que sobra além do local (a bigorna levada pelo vento de cima); o orçamento de páginas por
     * quadro e a assinatura do conteúdo (FNV-1a dos valores que mudam as colunas: mudou, o mapa é refeito inteiro).
     */
    /**
     * As páginas do mapa de cobertura em níveis no uniforme (R21 rodada 19): o orçamento de páginas por quadro, a
     * assinatura do conteúdo (FNV-1a dos valores que mudam os texels: a página de outra assinatura é refeita no quadro),
     * se o conteúdo muda no tempo (a função de cobertura recebe o tempo; o tempo evolui — as páginas são refeitas pela
     * idade) e quantos níveis.
     */
    private coveragePagesParams(cloud: CloudLayer): number[] {
        const d = cloud.data;
        const q = d.quality;
        const signature = fnv1a(
            JSON.stringify([
                d.base,
                d.top,
                cloud.shellTop,
                d.coverage,
                d.type,
                d.weather ?? null,
                q.coverage.texel,
                q.coverageExtent,
                cloud.coverageFunction?.data ?? null,
                cloud.pressureFunction?.data ?? null,
            ]),
        );
        const varying = cloud.coverageFunction !== undefined || d.weather !== undefined;
        return [q.coverage.budget, signature, varying ? 1 : 0, cloudCoverageLevels(q)];
    }

    private shadowMapParams(
        cloud: CloudLayer,
        sky: Sky,
        groundRadius: number,
        speed: number,
    ): { map: number[]; budget: number; signature: number } {
        const d = cloud.data;
        const q = d.quality;
        const drift = 0.1 * speed;
        const detail = drift > 0 ? d.detailScale / CLOUD_DETAIL_SIZE / drift / CLOUD_EROSION : 0;
        const limits = [
            detail,
            d.weather?.formation ?? 0,
            cloud.coverageFunction === undefined ? 0 : CLOUD_SHADOW_COVERAGE_EVOLUTION,
        ].filter((v) => v > 0);
        const evolution = limits.length === 0 ? 0 : Math.min(...limits);
        const extra = d.weather === undefined ? 0 : Math.max(d.weather.shear - 1, 0) * speed;
        const signature = fnv1a(
            JSON.stringify([
                groundRadius,
                d.base,
                d.top,
                cloud.shellTop,
                d.coverage,
                d.type,
                d.density,
                d.wind,
                d.shapeScale,
                d.detailScale,
                d.weather ?? null,
                q.shadow.texel,
                this.wanted ?? '',
                cloud.coverageFunction?.data ?? null,
                cloud.pressureFunction?.data ?? null,
                sky.data.radii,
            ]),
        );
        return {
            map: [q.shadow.texel, CLOUD_SHADOW_TOLERANCE, evolution, extra],
            budget: q.shadow.budget,
            signature,
        };
    }

    /**
     * Os campos do tempo no uniforme (spec 041, R19): f = 2Ω sin φ, os atritos e o tempo de formação; o padrão de sistemas
     * (o lado das células, a amplitude das baixas na latitude — a dada a 45° × f_e(φ)/f_e(45°), a anomalia escala com a
     * rotação — e o teto das altas pelo equilíbrio regular, 0,8·ρ f_e² R²/24, e a vida); o quadrado do tempo (o topo do
     * tempo bom como fração da casca, os texels, o lado — o do quadrado de cobertura — e o estêncil); as marcas. Sem o
     * tempo, só o topo do tempo bom (1: a casca inteira) — a densidade fora do mapa o lê.
     */
    private weatherParams(
        cloud: CloudLayer,
        thickness: number,
        valid: boolean,
    ): Record<'weather' | 'weatherPattern' | 'weatherMap' | 'weatherFlags', number[]> {
        const w = cloud.data.weather;
        const q = cloud.data.quality;
        if (w === undefined)
            return {
                weather: [0, CLOUD_WEATHER_FREE_DRAG, 0, 1],
                weatherPattern: [1, 0, 0, 1],
                weatherMap: [1, CLOUD_WEATHER_SIZE, q.coverageExtent, 1],
                weatherFlags: [0, 0, 0, 0],
            };
        const f = 2 * CLOUD_EARTH_OMEGA * Math.sin((w.latitude * Math.PI) / 180);
        const r = CLOUD_WEATHER_FREE_DRAG;
        const fe = Math.hypot(f, r);
        const fe45 = Math.hypot(2 * CLOUD_EARTH_OMEGA * Math.SQRT1_2, r);
        const amplitude = (w.amplitude * fe) / fe45;
        const highCap = (0.8 * 1.2 * fe * fe * w.scale * w.scale) / 24;
        const pressureSlot =
            cloud.pressureFunction === undefined
                ? 0
                : this.functionSlot(cloud, cloud.pressureFunction);
        return {
            weather: [f, r, w.friction, w.formation],
            weatherPattern: [w.scale, amplitude, highCap, w.lifetime],
            weatherMap: [
                Math.min(1, (cloud.data.top - cloud.data.base) / thickness),
                CLOUD_WEATHER_SIZE,
                q.coverageExtent,
                w.scale / CLOUD_WEATHER_STENCIL,
            ],
            weatherFlags: [1, pressureSlot, valid ? 1 : 0, w.seed],
        };
    }

    /** Slot do registro de parâmetros de uma função da camada no pool da forma dela. */
    private functionSlot(
        cloud: CloudLayer,
        fn:
            | CloudLayer['shapeFunction']
            | NonNullable<CloudLayer['coverageFunction']>
            | NonNullable<CloudLayer['pressureFunction']>,
    ): number {
        const id = this.world.entityIdOfResource(cloud);
        const schema = fn.getDescriptors()[0]?.schema;
        if (id === undefined || schema === undefined) return 0;
        this.functionPools.add(schema.name);
        return this.resources.poolSlotOf(schema.name, id) ?? 0;
    }
}
