import type {
    EngineCore,
    Frame,
    RenderTarget,
    TextureViewSpec,
    UniformBufferSpec,
} from '../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { FlowWork } from '../../scene/flows/FlowWork';
import type { EventBus } from '../../scene/events/EventBus';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    TransitionContext,
} from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { RenderFlow } from '../../scene/flows/RenderFlow';
import {
    slot,
    type ChannelSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type TargetSlot,
    type TextureSlot,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { World } from '../../scene/world/World';
import { Camera } from '../../elements/scene/Camera';
import {
    TAA_LIGHT_FORMAT,
    TAA_STATE_FORMAT,
    TemporalAntialiasing,
} from '../../elements/scene/TemporalAntialiasing';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { EffectRead, PostProcessEffect } from '../resources/PostProcessEffect';
import { ToneMapping, operatorIndex } from '../resources/ToneMapping';
import { wordBuffer } from '../../elements/gpu/compute/schemas';
import { FrameTargets, SCENE_COLOR_FORMAT } from '../app/FrameTargets';
import {
    EffectParamsSchema,
    PresentationParamsSchema,
    TemporalResolveParamsSchema,
} from './renderSchemas';
import {
    effectResources,
    effectsBase,
    exposureMeter,
    exposureResources,
    presentMultisampled,
    presentResources,
    presentSingle,
    temporalPresent,
    temporalResolve,
    temporalResources,
    temporalSharpen,
    temporalSlots,
} from './shaders';

/** Slots do pós-processamento. */
export interface PostSlots extends SlotMap {
    /** Cor HDR resolvida da cena (`FrameTargets.color`). */
    readonly scene: TextureSlot<false>;
    /** Cor multiamostrada da cena (`FrameTargets.samples`; ausente sem MSAA), para o resolve mapeado por amostra. */
    readonly samples: TextureSlot<true>;
    /** A apresentação da cena (`ToneMapping`); sem ela, a padrão (AgX, 0 EV, pontilhamento). */
    readonly presentation: SingletonSlot<true>;
    /** O canvas do quadro (o passe de apresentação). */
    readonly target: TargetSlot;
    /** Antisserrilhado da cena (spec 034): no modo temporal ou de acumulação, a resolução abre a cadeia. */
    readonly antialiasing: SingletonSlot<true>;
    /** Profundidade da cena (`FrameTargets.depth`): a reprojeção do histórico. */
    readonly depth: TextureSlot<true>;
    /** Vetores de movimento (`FrameTargets.motion`). */
    readonly motion: TextureSlot<true>;
    /** Máscara reativa (`FrameTargets.reactive`): onde o histórico recomeça. */
    readonly reactive: TextureSlot<true>;
    /** A luz que chega a cada pixel (`FrameTargets.light`: direta, total). */
    readonly light: TextureSlot<true>;
    /**
     * A radiância acima do teto da cor (`FrameTargets.overflow`, spec 041): pedida e lida pelos efeitos que a leem (o
     * `SkyOverflowFlow` a limpa e a escreve).
     */
    readonly overflow: TextureSlot<true>;
    /** Os alvos da cena (o pedido do excesso). */
    readonly targets: SingletonSlot<true>;
    /** A câmera ativa e o pool das matrizes (o deslocamento, a anterior e o corte). */
    readonly camera: SingletonSlot<true>;
    readonly cameras: PoolSlot<true>;
    /** As séries da resolução temporal (spec 037): a cor, o estado e a luz de cada pixel, a anterior e a do quadro. */
    readonly taaHistory: ChannelSlot<true>;
    readonly taaState: ChannelSlot<true>;
    readonly taaLight: ChannelSlot<true>;
    /** A série da exposição adaptada (spec 042): escrita pela medida, lida pela apresentação. */
    readonly exposure: ChannelSlot<true>;
    /** O espaço de trabalho da cadeia: pingue-pongue, sampler, parâmetros (spec 039). */
    readonly work: WorkSlot<PostWork>;
}

/** Ids do trabalho. */
const TAA_PARAMS = 'post_taa_params';
const SAMPLER = 'post_sampler';
const PRESENT_PARAMS = 'post_present_params';
/** A série da exposição adaptada (spec 042, T057). */
const EXPOSURE = 'post_exposure';
const PINGPONG = ['post_pp_a', 'post_pp_b'] as const;
const TAA_OUT = 'post_pp_taa_out';
const effectParamsId = (effect: PostProcessEffect): string => `post_params:${effect.name}`;
/** Id no trabalho da textura `id` do efeito (efeitos de vários passes, spec 041). */
const effectTextureId = (effect: PostProcessEffect, id: string): string =>
    `post_fx:${effect.name}:${id}`;

/**
 * Resource de trabalho do `PostFlow` (spec 039): os parâmetros da resolução temporal e da apresentação, o sampler, um
 * uniform de parâmetros por efeito e — com o canvas dimensionado — as duas texturas de pingue-pongue HDR e a imagem
 * resolvida, do tamanho do canvas (`sizeFromCanvas`: a C2 as recria no redimensionamento).
 */
class PostWork extends FlowWork {
    static readonly schema = new StructSchema('PostWork', {});
    /** O canvas tem tamanho: as texturas do tamanho dele entram no trabalho. */
    sized = false;
    /** Efeitos com uniform de parâmetros. */
    readonly effects: PostProcessEffect[] = [];

    constructor() {
        super();
        this.use({
            descriptors: (): readonly GPUDescriptor[] => [
                // Escritos da CPU (`writeNow`), cada um por si.
                {
                    id: TAA_PARAMS,
                    role: 'uniform',
                    schema: TemporalResolveParamsSchema,
                    upload: 'never',
                },
                {
                    id: SAMPLER,
                    role: 'sampler',
                    samplerShape: {
                        magFilter: 'linear',
                        minFilter: 'linear',
                        addressModeU: 'clamp-to-edge',
                        addressModeV: 'clamp-to-edge',
                    },
                },
                {
                    id: PRESENT_PARAMS,
                    role: 'uniform',
                    schema: PresentationParamsSchema,
                    upload: 'never',
                },
                // A exposição adaptada (linear, EV, a marca de escrita, a média medida), série temporal da 037.
                { ...wordBuffer(EXPOSURE, 16), history: { depth: 2 } },
                ...this.effects.map(
                    (e): GPUDescriptor => ({
                        id: effectParamsId(e),
                        role: 'uniform',
                        schema: EffectParamsSchema,
                        upload: 'never',
                    }),
                ),
                ...(this.sized
                    ? [...PINGPONG, TAA_OUT].map(
                          (id): GPUDescriptor => ({
                              id,
                              role: 'texture',
                              // Temporárias (spec 043): o conteúdo não passa do quadro.
                              textureShape: {
                                  format: SCENE_COLOR_FORMAT,
                                  sizeFromCanvas: true,
                                  transient: true,
                              },
                          }),
                      )
                    : []),
                // As texturas de trabalho dos efeitos de vários passes (spec 041: a pirâmide do espalhamento da lente).
                ...(this.sized
                    ? this.effects.flatMap((e) =>
                          (e.textures?.() ?? []).map(
                              (t): GPUDescriptor => ({
                                  id: effectTextureId(e, t.id),
                                  role: 'texture',
                                  textureShape: {
                                      format: SCENE_COLOR_FORMAT,
                                      sizeFromCanvas: true,
                                      canvasDivisor: t.divisor,
                                  },
                              }),
                          ),
                      )
                    : []),
            ],
        });
    }
}

const baseSlots = {
    scene: slot.texture(FrameTargets.schema, 'color', { access: 'read' }),
    samples: slot.texture(FrameTargets.schema, 'samples', { optional: true, access: 'read' }),
    presentation: slot.singleton(ToneMapping.schema, { optional: true }),
    target: slot.target('canvas'),
    antialiasing: slot.singleton(TemporalAntialiasing.schema, { optional: true }),
    depth: slot.texture(FrameTargets.schema, 'depth', { optional: true, access: 'read' }),
    motion: slot.texture(FrameTargets.schema, 'motion', { optional: true, access: 'read' }),
    // Lida e depois limpa, para o primeiro escritor do quadro seguinte.
    reactive: slot.texture(FrameTargets.schema, 'reactive', {
        optional: true,
        access: 'readWrite',
        after: ['RefractionMotionFlow', 'SkyReactiveFlow'],
    }),
    light: slot.texture(FrameTargets.schema, 'light', { optional: true, access: 'read' }),
    overflow: slot.texture(FrameTargets.schema, 'overflow', { optional: true, access: 'read' }),
    /** Os alvos da cena: o excesso da radiância é pedido só quando um efeito ativo o lê. */
    targets: slot.singleton(FrameTargets.schema, { optional: true }),
    camera: slot.singleton(Camera.schema, { optional: true }),
    cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
    ...temporalSlots,
} as const;

type Ctx = TransitionContext<PostSlots>;

/** Um passe de um efeito de vários passes (spec 041): o pipeline, a textura de trabalho desenhada e as leituras. */
interface StagePass {
    readonly pipeline: string;
    /** O descritor sem e com o excesso da radiância (só os passes que o leem têm as duas variantes). */
    readonly descriptors: readonly [PipelineDescriptor, PipelineDescriptor | undefined];
    /** Id no trabalho da textura desenhada. */
    readonly target: string;
    readonly reads: readonly EffectRead[];
}

/** Pipeline e uniform de parâmetros de um efeito (o id do uniform no trabalho). */
interface EffectPass {
    readonly pipeline: string;
    readonly descriptor: PipelineDescriptor;
    readonly params: string;
    /** Os passes antes do principal e o que o principal lê das texturas de trabalho. */
    readonly stages: readonly StagePass[];
    readonly mainReads: readonly EffectRead[];
    readonly effect: PostProcessEffect;
    /** Já preparado pela C2 (depois de a origem ser ligada). */
    prepared: boolean;
    /** A variante dos passes preparada (com ou sem o excesso), ou `undefined` antes da primeira. */
    stagesOverflow: boolean | undefined;
    /** Os parâmetros do efeito escritos e o buffer em que estão (escritos de novo só quando mudam). */
    written: Uint8Array | undefined;
    writtenBuffer: unknown;
}

/** Os mesmos bytes? */
function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
    if (a?.length !== b.length) return false;
    for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

/** A medida e a adaptação da exposição automática (spec 042, T057). */
const EXPOSURE_METER: PipelineDescriptor = {
    id: 'post:exposure',
    role: 'compute',
    shader: exposureMeter,
    entryPoints: ['exposure_meter_main'],
};

/** Apresentação padrão sem `ToneMapping` na cena. */
const DEFAULT_PRESENTATION = new ToneMapping();

/**
 * PostFlow — cadeia de pós-processamento e apresentação (spec 011): lê a cor HDR da cena (`FrameTargets.color`), aplica
 * os efeitos ligados em pingue-pongue `rgba16float` (`scene → pp[0] → pp[1] → …`) e termina na **apresentação** no
 * canvas — exposição, mapeamento de tons, sRGB e pontilhamento (`ToneMapping` da cena). Sem efeitos e com MSAA, a
 * apresentação lê a cor multiamostrada e mapeia cada amostra antes da média; sem MSAA, lê a cor resolvida.
 *
 * O espaço de trabalho — as duas texturas de pingue-pongue (do tamanho do canvas, recriadas pela C2 no
 * redimensionamento), o sampler, um uniform de parâmetros por efeito e o da apresentação — é do `PostWork` (spec 039);
 * os pipelines (um por efeito, os da apresentação por formato do canvas) são preparados e religados em transições. A saída HDR (`output: 'hdr'`) reconfigura o canvas no
 * `framePrepare` em que é pedida; sem suporte, cai no padrão e emite `presentationFallback` uma vez.
 */
export class PostFlow extends RenderFlow<PostSlots, 'idle'> {
    readonly type = 'PostFlow';
    readonly slots: PostSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', TransitionContext<PostSlots>>;

    private readonly core: EngineCore;
    /** O tamanho do alvo em que a vista deste estágio desenha. */
    private readonly targetSize: FlowContext['targetSize'];
    private readonly events: EventBus;
    private readonly effects: PostProcessEffect[] = [];
    private readonly passes = new Map<PostProcessEffect, EffectPass>();
    private readonly work: PostWork;
    /** Pipelines de apresentação já preparados (por id: entrada + formato do canvas). */
    private readonly presentPrepared = new Set<string>();

    /** Efeitos ligados no último `framePrepare`, em ordem. */
    private chain: readonly EffectPass[] = [];
    /** Pipeline da apresentação do último `framePrepare`. */
    private presentPipeline = '';
    private chainKey = '';
    /** Saída pedida da última vez que o canvas foi configurado por este estágio. */
    private requestedOutput: 'sdr' | 'hdr' = 'sdr';
    private readonly world: World;
    private readonly resources: ResourceDirectory;

    /**
     * O formato da série da cor neste quadro (o resolvido pela C2: `historyPrecision`, com o recuo sem
     * `float32-filterable`; spec 037) — o pipeline da resolução é um por formato.
     */
    private historyFormat: GPUTextureFormat = SCENE_COLOR_FORMAT;
    /** A resolução temporal grava neste quadro. */
    private taaActive = false;
    /**
     * O que foi escrito nos parâmetros da apresentação e nos da resolução temporal, e os buffers em que estão: as
     * escritas só se repetem quando um valor muda (a aplicação mexeu na apresentação, num efeito ou no modo) ou quando o
     * buffer é outro.
     */
    private writtenPresent: {
        operator?: number;
        exposure?: number;
        auto?: boolean;
        evMin?: number;
        evMax?: number;
        dither?: boolean;
        extended?: boolean;
    } = {};
    private writtenPresentBuffer: unknown = undefined;
    private writtenMode: number | undefined;
    private writtenModeBuffer: unknown = undefined;
    /**
     * O passe depois da resolução: a nitidez para os efeitos (`post:taa_sharpen`, no HDR) ou, sem efeitos, a nitidez
     * já apresentada no canvas (`post:taa_present:*`, G2).
     */
    private taaFinal = '';
    private readonly taaPrepared = new Set<string>();
    /** Os pipelines dos passes dos efeitos de vários passes já preparados. */
    private readonly stagePrepared = new Set<string>();
    /** O excesso da radiância existe neste quadro: os passes que o leem usam a variante com ele. */
    private overflowActive = false;
    /** A exposição automática mede neste quadro. */
    private metering = false;
    /** A cor da cena ligada à medida da exposição (outra = religa) e o pipeline dela preparado. */
    private meterScene: TextureViewSpec | undefined;
    private meterPrepared = false;
    /** A medida espera ligação: a cor da cena é outra, ou a primeira vez. */
    private meterDirty = true;

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        this.targetSize = ctx.targetSize;
        this.events = ctx.events;
        this.world = ctx.world;
        this.resources = ctx.resources;
        const work = new PostWork();
        this.work = work;
        this.slots = {
            ...baseSlots,
            exposure: slot.channel(PostWork.schema, EXPOSURE, { optional: true }),
            work: slot.work(() => work),
        };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        // O trabalho já está na cena: as fontes privadas ligam ao que a C2 alocou.
                        c.bind(
                            new Map<WgslResource, BindingSource>([
                                [effectResources.sampler, this.resources.samplerOf(work, SAMPLER)!],
                                [presentResources.params, this.uniform(PRESENT_PARAMS)],
                                [temporalResources.params, this.uniform(TAA_PARAMS)],
                            ]),
                        );
                        this.resizePingPong(c);
                    },
                },
                canvasReconfigured: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.resizePingPong(c);
                    },
                },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.prepareChain(c);
                    },
                },
                // A apresentação ou a cor multiamostrada trocou (Resource novo): religa a cadeia.
                slotChanged: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.chainKey = '';
                        this.prepareChain(c);
                    },
                },
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                // O pool das matrizes de câmera realocado: a C2 religa a fonte.
                poolReallocated: 'ignore',
            },
        };
    }

    /**
     * Empilha um efeito na cadeia (antes da apresentação). A ordem importa: efeitos são aplicados em sequência
     * (`Bloom → Vignette → …`), todos sobre o HDR; desligar um (`data.enabled = false`) o tira da cadeia sem removê-lo.
     * Builder fluente.
     */
    addEffect(effect: PostProcessEffect): this {
        this.effects.push(effect);
        return this;
    }

    /** Grava os efeitos e a apresentação preparados em `framePrepare`. */
    dispatch(frame: Frame, bound: BoundFlow<PostSlots>): void {
        this.record(frame, bound);
    }

    /** Os efeitos e a apresentação. */
    private record(frame: Frame, bound: BoundFlow<PostSlots>): void {
        const canvas = this.colorView(frame, bound.slots.target);
        if (canvas === undefined || this.presentPipeline === '') return;
        // A exposição automática: a medida da cor da cena e a adaptação, antes de quem apresenta.
        const meter = bound.pipelines.get(EXPOSURE_METER.id);
        const exposure = bound.slots.exposure;
        if (this.metering && meter?.role === 'compute' && meter.ready && exposure !== undefined) {
            frame.compute('PostFlow.exposure', (pass) => {
                pass.bind.setPipeline(meter.spec);
                meter.bindTo(pass.bind);
                pass.dispatch.workgroups(1);
            });
            exposure.written();
        }
        const { taaHistory, taaState, taaLight } = bound.slots;
        if (
            this.taaActive
            && this.taaOut !== null
            && taaHistory !== undefined
            && taaState !== undefined
            && taaLight !== undefined
        ) {
            // A resolução temporal abre a cadeia: escreve as fatias do quadro das séries (a cor, o estado e a luz), que a
            // cadeia e a apresentação leem e o quadro seguinte lê como as anteriores.
            const resolve = bound.pipelines.get(`post:taa:${this.historyFormat}`);
            if (resolve?.role !== 'render' || !resolve.ready) return;
            const attachment = (view: TextureViewSpec) =>
                ({ view, loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' }) as const;
            const target: RenderTarget = {
                colorAttachments: [
                    attachment(taaHistory.view(0)!),
                    attachment(taaState.view(0)!),
                    attachment(taaLight.view(0)!),
                ],
            };
            frame.render(target, 'PostFlow.temporalResolve', (p) => {
                p.bind.setPipeline(resolve.spec);
                resolve.bindTo(p.bind);
                p.draw.vertices(3);
            });
            taaHistory.written();
            taaState.written();
            taaLight.written();
            // A máscara reativa lida: limpa para o quadro seguinte (quem a escreve mistura pelo máximo, spec 041).
            const reactive = bound.slots.reactive;
            if (reactive !== undefined)
                frame.render(
                    {
                        colorAttachments: [
                            {
                                view: reactive.view,
                                loadOp: 'clear',
                                clearValue: [0, 0, 0, 0],
                                storeOp: 'store',
                            },
                        ],
                    },
                    'PostFlow.reactiveClear',
                    () => {},
                );
            // Nitidez adaptativa ao movimento, fora do histórico; sem efeitos, já apresentada no canvas (G2).
            const sharpen = bound.pipelines.get(this.taaFinal);
            if (sharpen?.role !== 'render' || !sharpen.ready) return;
            const presents = this.chain.length === 0;
            frame.render(
                {
                    colorAttachments: [
                        {
                            view: presents ? canvas : this.taaOut.view,
                            loadOp: 'clear',
                            clearValue: [0, 0, 0, 1],
                            storeOp: 'store',
                        },
                    ],
                },
                presents ? 'PostFlow.present' : 'PostFlow.temporalSharpen',
                (p) => {
                    p.bind.setPipeline(sharpen.spec);
                    sharpen.bindTo(p.bind);
                    p.draw.vertices(3);
                },
            );
            if (presents) return;
        }
        const passes = [...this.chain.map((p) => p.pipeline), this.presentPipeline];
        for (let i = 0; i < passes.length; i++) {
            const id = passes[i]!;
            // Os passes antes do principal (efeitos de vários passes, spec 041), cada um na sua textura de trabalho.
            for (const stage of this.chain[i]?.stages ?? []) {
                const sp = bound.pipelines.get(this.stageId(stage));
                const view = this.workView(stage.target);
                if (sp?.role !== 'render' || !sp.ready || view === undefined) return;
                frame.render(
                    {
                        colorAttachments: [
                            { view, loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' },
                        ],
                    },
                    `PostFlow.${stage.pipeline.slice(5)}`,
                    (p) => {
                        p.bind.setPipeline(sp.spec);
                        sp.bindTo(p.bind);
                        p.draw.vertices(3);
                    },
                );
            }
            const prepared = bound.pipelines.get(id);
            if (prepared?.role !== 'render' || !prepared.ready) return;
            const isLast = i === passes.length - 1;
            const view = isLast ? canvas : this.pingpong!.views[i % 2]!;
            const target: RenderTarget = {
                colorAttachments: [
                    { view, loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' },
                ],
            };
            frame.render(target, isLast ? 'PostFlow.present' : `PostFlow.${id.slice(5)}`, (p) => {
                p.bind.setPipeline(prepared.spec);
                prepared.bindTo(p.bind);
                p.draw.vertices(3);
            });
        }
    }

    /** O pingue-pongue, o sampler e os uniforms são do `PostWork` (a C2 os libera com ele). */
    override dispose(): void {
        this.passes.clear();
    }

    /** A vista da textura de trabalho `id` (já com o prefixo do efeito), ou `undefined` antes de a C2 a alocar. */
    private workView(id: string): TextureViewSpec | undefined {
        return this.resources.textureViewOf(this.work, id);
    }

    /** O pipeline do passe na variante deste quadro (com ou sem o excesso da radiância). */
    private stageId(stage: StagePass): string {
        return this.overflowActive && stage.descriptors[1] !== undefined
            ? stage.descriptors[1].id
            : stage.descriptors[0].id;
    }

    /** O uniform do trabalho `id` alocado pela C2. */
    private uniform(id: string): UniformBufferSpec {
        return this.resources.bufferOf(this.work, id) as UniformBufferSpec;
    }

    /** As vistas do pingue-pongue HDR (do tamanho do canvas), ou `null` antes de o canvas ter tamanho. */
    private get pingpong(): { readonly views: readonly [TextureViewSpec, TextureViewSpec] } | null {
        const a = this.resources.textureViewOf(this.work, PINGPONG[0]);
        const b = this.resources.textureViewOf(this.work, PINGPONG[1]);
        return a === undefined || b === undefined ? null : { views: [a, b] };
    }

    /** A imagem resolvida com a nitidez adaptativa (o que a cadeia e a apresentação leem; do tamanho do canvas). */
    private get taaOut(): { readonly view: TextureViewSpec } | null {
        const view = this.resources.textureViewOf(this.work, TAA_OUT);
        return view === undefined ? null : { view };
    }

    /**
     * Texturas de pingue-pongue HDR do tamanho do canvas: declaradas no trabalho quando o canvas tem tamanho (a C2 as
     * recria quando ele muda, antes de os Flows reagirem); a cadeia é religada às vistas novas.
     */
    private resizePingPong(ctx: Ctx): void {
        const size = this.targetSize();
        if (size === undefined || size.width === 0 || size.height === 0) return;
        if (!this.work.sized) {
            this.work.sized = true;
            this.work.refresh();
        }
        this.chainKey = '';
        this.prepareChain(ctx);
    }

    /**
     * Resolução temporal do quadro (spec 034): ativa com o antisserrilhado temporal ou de acumulação, a profundidade
     * sem MSAA e uma câmera. Pede as séries (os canais temporais do `TemporalAntialiasing`, spec 037), escreve os
     * parâmetros e liga/prepara o pipeline do formato da série da cor.
     * Com `presents` (nenhum efeito), a nitidez apresenta no canvas (G2). Devolve a vista da imagem resolvida deste
     * quadro, ou `undefined` sem a resolução.
     */
    private prepareTemporal(ctx: Ctx, presents: boolean): TextureViewSpec | undefined {
        const aa = ctx.bound.slots.antialiasing?.resource as TemporalAntialiasing | undefined;
        const depth = ctx.bound.slots.depth;
        const motion = ctx.bound.slots.motion;
        const reactive = ctx.bound.slots.reactive;
        const light = ctx.bound.slots.light;
        if (
            aa === undefined
            || !aa.jitters
            || depth === undefined
            || motion === undefined
            || reactive === undefined
            || light === undefined
            || ctx.bound.slots.samples !== undefined
            || ctx.bound.slots.camera === undefined
            || this.taaOut === null
        ) {
            this.taaActive = false;
            return undefined;
        }
        // As séries sob demanda: alocadas com a primeira resolução (a C2 as recria no redimensionamento).
        for (const id of ['history', 'state', 'light']) this.resources.ensureAllocated(aa, id);
        const series = ctx.bound.slots.taaHistory;
        if (series?.allocated !== true || series.format === undefined) {
            this.taaActive = false;
            return undefined;
        }
        this.historyFormat = series.format;
        this.taaActive = true;
        const modeBuffer = this.resources.bufferOf(this.work, TAA_PARAMS);
        if (aa.data.mode !== this.writtenMode || modeBuffer !== this.writtenModeBuffer) {
            this.writtenMode = aa.data.mode;
            this.writtenModeBuffer = modeBuffer;
            this.resources.writeNow(
                this.work,
                TAA_PARAMS,
                TemporalResolveParamsSchema.pack({ mode: aa.data.mode }),
            );
        }
        const id = `post:taa:${this.historyFormat}`;
        // O que cada passe lê do quadro (as séries vêm dos slots: a resolução lê as anteriores, a nitidez as do quadro).
        const frameInputs = (pipeline: string): [BindingKey, BindingSource][] => [
            [{ pipeline, resource: temporalResources.depth }, depth.view],
            [{ pipeline, resource: temporalResources.motion }, motion.view],
            [{ pipeline, resource: temporalResources.reactive }, reactive.view],
            [{ pipeline, resource: temporalResources.light }, light.view],
        ];
        ctx.bind(
            new Map<BindingKey, BindingSource>([
                [{ pipeline: id, resource: effectResources.source }, ctx.bound.slots.scene.view],
                ...frameInputs(id),
            ]),
        );
        const format = this.core.canvasFormat;
        const sharpenId = presents ? `post:taa_present:${format}` : 'post:taa_sharpen';
        this.taaFinal = sharpenId;
        ctx.bind(new Map<BindingKey, BindingSource>(frameInputs(sharpenId)));
        if (!this.taaPrepared.has(sharpenId)) {
            ctx.prepare({
                id: sharpenId,
                role: 'render',
                shader: presents ? temporalPresent : temporalSharpen,
                entryPoints: [
                    'vs_fullscreen',
                    presents ? 'fs_temporal_present' : 'fs_temporal_sharpen',
                ],
                topology: 'triangle-list',
                colorTargets: [{ format: presents ? format : SCENE_COLOR_FORMAT }],
            });
            this.taaPrepared.add(sharpenId);
        }
        if (!this.taaPrepared.has(id)) {
            ctx.prepare({
                id,
                role: 'render',
                shader: temporalResolve,
                entryPoints: ['vs_fullscreen', 'fs_temporal_resolve'],
                topology: 'triangle-list',
                colorTargets: [
                    { format: this.historyFormat },
                    { format: TAA_STATE_FORMAT },
                    { format: TAA_LIGHT_FORMAT },
                ],
            });
            this.taaPrepared.add(id);
        }
        return this.taaOut.view;
    }

    /** Descritor e uniform de parâmetros do efeito, criados uma vez; o efeito escreve no pingue-pongue HDR. */
    private passOf(effect: PostProcessEffect, ctx: Ctx): EffectPass {
        const cached = this.passes.get(effect);
        if (cached !== undefined) return cached;
        // O uniform do efeito entra no trabalho (a C2 o aloca na redescrição).
        const params = effectParamsId(effect);
        this.work.effects.push(effect);
        this.work.refresh();
        const id = `post:${effect.name}`;
        // Efeito próprio (fragmentModule, com requires: [effectsBase]) → shader dele; padrão: o comum.
        const descriptor: PipelineDescriptor = {
            id,
            role: 'render',
            shader: effect.fragmentModule?.() ?? effectsBase,
            entryPoints: ['vs_fullscreen', effect.fragmentEntry],
            topology: 'triangle-list',
            colorTargets: [{ format: SCENE_COLOR_FORMAT }],
        };
        // Os passes antes do principal (spec 041): um pipeline por passe (e, nos que leem o excesso da radiância, a
        // variante com ele), todos com o uniform do efeito.
        const stages = (effect.stages?.() ?? []).map((st): StagePass => {
            const variant = (overflow: boolean): PipelineDescriptor => ({
                id: `${id}:${st.id}${overflow ? ':overflow' : ''}`,
                role: 'render',
                shader: effect.fragmentModule?.(overflow) ?? effectsBase,
                entryPoints: ['vs_fullscreen', st.entry],
                topology: 'triangle-list',
                colorTargets: [{ format: SCENE_COLOR_FORMAT }],
            });
            return {
                pipeline: `${id}:${st.id}`,
                descriptors: [variant(false), st.overflow === true ? variant(true) : undefined],
                target: effectTextureId(effect, st.target),
                reads: st.reads.map(([r, from]) => [
                    r,
                    from === 'source' ? from : effectTextureId(effect, from),
                ]),
            };
        });
        const uniform = this.uniform(params);
        ctx.bind(
            new Map<BindingKey, BindingSource>([
                [{ pipeline: id, resource: effectResources.params }, uniform],
                ...stages.flatMap((st) =>
                    st.descriptors
                        .filter((d): d is PipelineDescriptor => d !== undefined)
                        .map((d): [BindingKey, BindingSource] => [
                            { pipeline: d.id, resource: effectResources.params },
                            uniform,
                        ]),
                ),
            ]),
        );
        const mainReads = (effect.mainReads?.() ?? []).map(
            ([r, from]): EffectRead => [
                r,
                from === 'source' ? from : effectTextureId(effect, from),
            ],
        );
        const pass: EffectPass = {
            pipeline: id,
            descriptor,
            params,
            stages,
            mainReads,
            effect,
            prepared: false,
            stagesOverflow: undefined,
            written: undefined,
            writtenBuffer: undefined,
        };
        this.passes.set(effect, pass);
        return pass;
    }

    /** Liga a cor da cena à medida da exposição e pede o pipeline dela na primeira vez. */
    private bindMeter(ctx: Ctx): void {
        this.meterDirty = false;
        const view = ctx.bound.slots.scene.view;
        ctx.bind(new Map<WgslResource, BindingSource>([[exposureResources.scene, view]]));
        this.meterScene = view;
        if (!this.meterPrepared) {
            ctx.prepare(EXPOSURE_METER);
            this.meterPrepared = true;
        }
    }

    /** Pipeline da apresentação para a origem (multiamostrada ou resolvida) e o formato atual do canvas. */
    private presentDescriptor(multisampled: boolean): PipelineDescriptor {
        const format = this.core.canvasFormat;
        return {
            id: `post:present${multisampled ? '_ms' : ''}:${format}`,
            role: 'render',
            shader: multisampled ? presentMultisampled : presentSingle,
            entryPoints: ['vs_fullscreen', multisampled ? 'fs_present_ms' : 'fs_present'],
            topology: 'triangle-list',
            colorTargets: [{ format }],
        };
    }

    /**
     * Saída do canvas conforme a apresentação: `hdr` reconfigura o canvas (rgba16float, mapeamento estendido) no
     * quadro em que é pedida; sem suporte, o núcleo volta ao padrão e a cena recebe `presentationFallback`.
     */
    private applyOutput(requested: 'sdr' | 'hdr'): void {
        if (requested === this.requestedOutput || this.core.canvasSize() === undefined) return;
        this.requestedOutput = requested;
        const hdr = requested === 'hdr';
        this.core.reconfigureCanvas({
            ...this.core.canvasOptions,
            toneMapping: hdr ? 'extended' : 'standard',
            format: hdr ? 'rgba16float' : 'preferred',
        });
        if (hdr && this.core.canvasOutput.toneMapping !== 'extended') {
            this.events.emit('presentationFallback', {
                requested: 'hdr',
                reason: 'o navegador ou a tela não aceitam o mapeamento de tons estendido do canvas',
            });
        }
    }

    /**
     * Antes da gravação: a apresentação (saída do canvas e parâmetros), a cadeia dos efeitos ligados e, quando ela
     * muda, a origem de cada passe religada (`scene` para o primeiro; senão o pingue-pongue anterior; a apresentação lê
     * o último efeito, ou a cena — multiamostrada quando há MSAA e nenhum efeito). Passes novos são preparados depois de
     * terem a origem ligada.
     */
    private prepareChain(ctx: Ctx): void {
        if (this.pingpong === null) return;
        const presentation = (ctx.bound.slots.presentation?.resource
            ?? DEFAULT_PRESENTATION) as ToneMapping;
        const data = presentation.data;
        this.applyOutput(data.output);
        const extended = this.core.canvasOutput.toneMapping === 'extended';
        const operator = operatorIndex(data.operator);
        // A automática só com o `ToneMapping` na cena; com ela, o uniforme leva a compensação no lugar da exposição.
        const auto = data.auto && ctx.bound.slots.presentation !== undefined;
        const ev = auto ? data.compensation : data.exposure;
        const presentBuffer = this.resources.bufferOf(this.work, PRESENT_PARAMS);
        const w = this.writtenPresent;
        if (
            presentBuffer !== this.writtenPresentBuffer
            || w.operator !== operator
            || w.exposure !== ev
            || w.auto !== auto
            || w.evMin !== data.range[0]
            || w.evMax !== data.range[1]
            || w.dither !== data.dither
            || w.extended !== extended
        ) {
            this.writtenPresent = {
                operator,
                exposure: ev,
                auto,
                evMin: data.range[0],
                evMax: data.range[1],
                dither: data.dither,
                extended,
            };
            this.writtenPresentBuffer = presentBuffer;
            this.resources.writeNow(
                this.work,
                PRESENT_PARAMS,
                PresentationParamsSchema.pack({
                    toneOperator: operator,
                    exposure: Math.pow(2, ev),
                    dither: data.dither ? 1 : 0,
                    output: extended ? 1 : 0,
                    automatic: auto ? 1 : 0,
                    evMin: data.range[0],
                    evMax: data.range[1],
                    _pad0: 0,
                }),
            );
        }
        // A medida da exposição lê a cor da cena (antes dos efeitos); o pipeline é preparado quando ela é pedida.
        this.metering = auto;
        if (auto) {
            if (ctx.bound.slots.scene.view !== this.meterScene) this.meterDirty = true;
            if (this.meterDirty) this.bindMeter(ctx);
        }

        const enabled = this.effects.filter((e) => e.isEnabled);
        // Um efeito de vários passes entra quando as texturas de trabalho dele existem (a C2 as aloca depois do pedido).
        const chain = enabled
            .map((e) => this.passOf(e, ctx))
            .filter((p) =>
                [...p.stages.map((st) => st.target), ...p.mainReads.map(([, f]) => f)].every(
                    (t) => t === 'source' || this.workView(t) !== undefined,
                ),
            );
        for (const pass of chain) {
            const bytes = pass.effect.paramsBytes();
            const buffer = this.resources.bufferOf(this.work, pass.params);
            if (buffer === pass.writtenBuffer && sameBytes(pass.written, bytes)) continue;
            pass.written = bytes;
            pass.writtenBuffer = buffer;
            this.resources.writeNow(this.work, pass.params, bytes);
        }
        // O excesso da radiância (o disco do sol acima do teto da cor) só existe quando um efeito ativo o lê: sem ele, o
        // `SkyOverflowFlow` não desenha nem guarda nada.
        const targets = ctx.bound.slots.targets?.resource as FrameTargets | undefined;
        if (
            targets !== undefined
            && chain.some((p) => p.stages.some((st) => st.descriptors[1] !== undefined))
        )
            this.resources.ensureAllocated(targets, 'overflow');
        const overflow = ctx.bound.slots.overflow;
        this.overflowActive = overflow !== undefined;
        // Com a resolução temporal, a cadeia e a apresentação leem a imagem resolvida, não a cor crua da cena.
        const resolved = this.prepareTemporal(ctx, chain.length === 0);
        this.chain = chain;
        if (resolved !== undefined && chain.length === 0) {
            // A resolução já apresenta no canvas (G2): sem passe de apresentação.
            this.presentPipeline = this.taaFinal;
            return;
        }
        const scene = resolved ?? ctx.bound.slots.scene.view;
        const samples = ctx.bound.slots.samples;
        const multisampled = chain.length === 0 && samples !== undefined;
        const present = this.presentDescriptor(multisampled);
        const presentSource =
            chain.length === 0
                ? multisampled
                    ? samples.view
                    : scene
                : this.pingpong.views[(chain.length - 1) % 2]!;
        const workKey = chain
            .flatMap((p) => p.stages.map((st) => this.workView(st.target)?.discriminator ?? ''))
            .join(',');
        const key = `${chain.map((p) => p.pipeline).join('|')}>${present.id}#${scene.discriminator ?? ''}#${presentSource.discriminator ?? ''}#${workKey}#${overflow?.view.discriminator ?? '-'}`;
        if (key !== this.chainKey) {
            const sources = new Map<BindingKey, BindingSource>();
            chain.forEach((pass, i) => {
                const source = i === 0 ? scene : this.pingpong!.views[(i - 1) % 2]!;
                const view = (from: string): TextureViewSpec =>
                    from === 'source' ? source : this.workView(from)!;
                sources.set({ pipeline: pass.pipeline, resource: effectResources.source }, source);
                for (const [r, from] of pass.mainReads)
                    sources.set({ pipeline: pass.pipeline, resource: r }, view(from));
                for (const st of pass.stages)
                    for (const d of st.descriptors) {
                        if (d === undefined) continue;
                        for (const [r, from] of st.reads)
                            sources.set({ pipeline: d.id, resource: r }, view(from));
                        if (d === st.descriptors[1] && overflow !== undefined)
                            sources.set(
                                { pipeline: d.id, resource: effectResources.overflow },
                                overflow.view,
                            );
                    }
            });
            sources.set(
                {
                    pipeline: present.id,
                    resource: multisampled ? presentResources.samples : effectResources.source,
                },
                presentSource,
            );
            ctx.bind(sources);
            this.chainKey = key;
        }
        for (const pass of chain) {
            if (pass.stagesOverflow !== this.overflowActive) {
                for (const st of pass.stages) {
                    const d =
                        this.overflowActive && st.descriptors[1] !== undefined
                            ? st.descriptors[1]
                            : st.descriptors[0];
                    if (!this.stagePrepared.has(d.id)) {
                        ctx.prepare(d);
                        this.stagePrepared.add(d.id);
                    }
                }
                pass.stagesOverflow = this.overflowActive;
            }
            if (pass.prepared) continue;
            ctx.prepare(pass.descriptor);
            pass.prepared = true;
        }
        if (!this.presentPrepared.has(present.id)) {
            ctx.prepare(present);
            this.presentPrepared.add(present.id);
        }
        this.chain = chain;
        this.presentPipeline = present.id;
    }
}
