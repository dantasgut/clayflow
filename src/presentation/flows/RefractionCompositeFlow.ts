import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { EngineCore, Frame, RenderTarget, TextureViewSpec } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { RenderFlow } from '../../scene/flows/RenderFlow';
import {
    slot,
    type ChannelSlot,
    type SingletonSlot,
    type SlotMap,
    type TargetSlot,
    type TextureSlot,
} from '../../scene/flows/slots';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { Refraction } from '../../elements/lighting/refraction/Refraction';
import {
    refractionComposite,
    refractionCompositeDenoised,
    refractionReflection,
    refractionResources as R,
    refractionSignalSlots,
} from '../../elements/lighting/refraction/shaders';
import { TemporalFilter } from '../../elements/lighting/temporal/TemporalFilter';
import { temporalFilterResources } from '../../elements/lighting/temporal/shaders';
import { FrameTargets, LIGHT_FORMAT } from '../app/FrameTargets';

/** Mistura aditiva na cor, sem tocar o alfa do alvo. */
const ADDITIVE: GPUBlendState = {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};

/** Slots da composição da refração. */
export interface RefractionCompositeSlots extends SlotMap {
    /** A refração da cena (o pedido, a radiância traçada e a profundidade do pedido). */
    readonly refraction: SingletonSlot<false>;
    /** O filtro de sinal traçado da cena: quando produziu, a cor composta é a filtrada. */
    readonly denoiser: SingletonSlot<true>;
    /** Cor e profundidade da cena (a composição escreve as duas nos pixels com pedido). */
    readonly target: TargetSlot;
    /**
     * A luz que chega (`FrameTargets.light`, sem MSAA): nos pixels com pedido, "sem luz medida" — a luz do opaco de trás
     * não reilumina o histórico da resolução temporal (T065h).
     */
    readonly light: TextureSlot<true>;
    /** A radiância traçada, série temporal (spec 037; spec 042, T047): a fatia de agora pelo canal. */
    readonly refractionRadiance: ChannelSlot<true>;
}

type Ctx = TransitionContext<RefractionCompositeSlots>;

/**
 * RefractionCompositeFlow — composição da refração traçada nos alvos da cena (spec 034, R1, T045).
 *
 * Na fase `forward`, depois do traçado (`RefractionFlow`) e antes da água: um triângulo de tela cheia — com MSAA, nas
 * amostras, resolvidas na cor — escreve, em cada pixel com pedido, a radiância que o traçado achou para o raio daquele
 * pixel, com a névoa até a primeira interface, e a profundidade dessa interface (a água, os sprites seguintes e a
 * resolução temporal a veem). Não lê a cor da cena: o que está atrás do transmissivo vem só do raio. Só desenha no
 * quadro em que o traçado produziu a radiância; quando o filtro de sinal traçado produziu a cor filtrada
 * (`TemporalFilter.output`, com o antisserrilhado temporal), compõe ela.
 *
 * O reflexo traçado dos opacos lisos (spec 011, T114), quando o desenho alocou o peso dele (`reflectance`): um segundo
 * triângulo, em mistura aditiva e sem profundidade, soma nos pixels com pedido de reflexo a radiância do raio refletido
 * pelo peso do lobo — a cor e a profundidade do desenho ficam.
 */
export class RefractionCompositeFlow extends RenderFlow<RefractionCompositeSlots, 'idle'> {
    readonly type = 'RefractionCompositeFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.descriptor(Refraction.schema, 'request'),
        use.descriptor(Refraction.schema, 'requestDepth'),
        use.descriptor(Refraction.schema, 'reflectance'),
        use.descriptor(TemporalFilter.schema, 'output'),
    ];
    readonly slots: RefractionCompositeSlots = {
        refraction: slot.singleton(Refraction.schema),
        denoiser: slot.singleton(TemporalFilter.schema, { optional: true }),
        target: slot.target({
            color: { schema: FrameTargets.schema, descId: 'color' },
            depth: { schema: FrameTargets.schema, descId: 'depth' },
            samples: { schema: FrameTargets.schema, descId: 'samples' },
            after: ['ForwardFlow', 'ParticleFlow'],
        }),
        light: slot.texture(FrameTargets.schema, 'light', {
            optional: true,
            access: 'readWrite',
            after: ['ForwardFlow'],
        }),
        refractionRadiance: refractionSignalSlots.refractionRadiance,
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly core: EngineCore;
    private readonly resources: ResourceDirectory;
    /** Pipelines preparados (por formato e amostras do alvo): com a amostra crua e com a cor filtrada. */
    private pipeline: string | undefined;
    private denoisedPipeline: string | undefined;
    /** O pipeline do reflexo dos opacos (com o peso do reflexo alocado). */
    private reflectionPipeline: string | undefined;
    /** Fontes ligadas (outras = religa: redimensionamento). */
    private bound: readonly unknown[] = [];

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        this.resources = ctx.resources;
        this.transitions = {
            '*': {
                slotsResolved: 'ignore',
                slotChanged: 'ignore',
                poolReallocated: 'ignore',
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                canvasReconfigured: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.prepare(c);
                        // Sem a radiância traçada neste quadro, nada a compor: o estágio para (spec 043).
                        if (
                            !this.resources.isProduced(
                                c.bound.slots.refraction.resource,
                                'radiance',
                            )
                        )
                            c.idle();
                    },
                },
            },
        };
    }

    /** Compõe o traçado sobre a cena, nos pixels com pedido. */
    dispatch(frame: Frame, bound: BoundFlow<RefractionCompositeSlots>): void {
        if (this.pipeline === undefined) return;
        const denoiser = bound.slots.denoiser?.resource;
        const filtered =
            this.denoisedPipeline === undefined
            || denoiser === undefined
            || !this.resources.isProduced(denoiser, 'output')
                ? undefined
                : bound.pipelines.get(this.denoisedPipeline);
        const prepared =
            filtered?.role === 'render' && filtered.ready
                ? filtered
                : bound.pipelines.get(this.pipeline);
        if (prepared?.role !== 'render' || !prepared.ready) return;
        const target = bound.slots.target;
        const color = this.colorAttachment(frame, target, { loadOp: 'load' });
        if (color === undefined || target.depth === undefined) return;
        const renderTarget: RenderTarget = {
            colorAttachments: [
                color,
                ...this.lightOf(bound.slots).map((view) => ({
                    view,
                    loadOp: 'load' as const,
                    storeOp: 'store' as const,
                })),
            ],
            depthStencilAttachment: {
                view: target.depth,
                depthLoadOp: 'load',
                depthStoreOp: 'store',
            },
        };
        frame.render(renderTarget, 'RefractionCompositeFlow', (pass) => {
            pass.bind.setPipeline(prepared.spec);
            prepared.bindTo(pass.bind);
            pass.draw.vertices(3);
        });
        this.dispatchReflection(frame, bound);
    }

    /** Soma o reflexo traçado dos opacos lisos à cor da cena, nos pixels com pedido de reflexo. */
    private dispatchReflection(frame: Frame, bound: BoundFlow<RefractionCompositeSlots>): void {
        if (this.reflectionPipeline === undefined) return;
        const prepared = bound.pipelines.get(this.reflectionPipeline);
        if (prepared?.role !== 'render' || !prepared.ready) return;
        const color = this.colorAttachment(frame, bound.slots.target, { loadOp: 'load' });
        if (color === undefined) return;
        frame.render(
            { colorAttachments: [color] },
            'RefractionCompositeFlow.reflection',
            (pass) => {
                pass.bind.setPipeline(prepared.spec);
                prepared.bindTo(pass.bind);
                pass.draw.vertices(3);
            },
        );
    }

    /**
     * Liga o pedido, a radiância, a profundidade do pedido e a cor filtrada, quando alocada (quando mudam), e prepara
     * os pipelines do alvo.
     */
    private prepare(c: Ctx): void {
        const refraction = c.bound.slots.refraction.resource;
        const denoiser = c.bound.slots.denoiser?.resource;
        // A radiância vem pelo canal dela (spec 037).
        const views = (['request', 'requestDepth'] as const).map((id) =>
            this.resources.textureViewOf(refraction, id),
        );
        const denoised =
            denoiser === undefined ? undefined : this.resources.textureViewOf(denoiser, 'output');
        const [request, requestDepth] = views;
        if (request === undefined || requestDepth === undefined) return;
        const reflectance = this.resources.textureViewOf(refraction, 'reflectance');
        if ([...views, denoised, reflectance].some((v, k) => v !== this.bound[k])) {
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [R.request, request],
                    [R.requestDepth, requestDepth],
                    ...(denoised === undefined
                        ? []
                        : [[temporalFilterResources.output, denoised] as const]),
                    ...(reflectance === undefined ? [] : [[R.reflectance, reflectance] as const]),
                ]),
            );
            this.bound = [...views, denoised, reflectance];
        }
        const target = c.bound.slots.target;
        const format = target.format ?? this.core.canvasFormat;
        const samples = target.sampleCount;
        // Com o alvo da luz (sem MSAA), outro pipeline: o anexo a mais.
        const light = this.lightOf(c.bound.slots).map(() => ({ format: LIGHT_FORMAT }));
        const lit = light.map(() => ':light').join('');
        const pipeline = (id: string, shader: WgslModule, entry: string): void => {
            c.prepare({
                id,
                role: 'render',
                shader,
                entryPoints: ['refraction_screen_vs', entry],
                topology: 'triangle-list',
                cullMode: 'none',
                colorTargets: [{ format }, ...light],
                // O pedido já é só o que está à frente dos opacos: a profundidade dele substitui a da cena.
                depth: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
                multisample: { count: samples },
            });
        };
        // O reflexo dos opacos: só a cor, somada (sem profundidade nem a luz que chega).
        const reflectionId =
            reflectance === undefined ? undefined : `refraction_reflection:${format}:${samples}`;
        if (reflectionId !== this.reflectionPipeline) {
            if (this.reflectionPipeline !== undefined) c.release(this.reflectionPipeline);
            this.reflectionPipeline = reflectionId;
            if (reflectionId !== undefined)
                c.prepare({
                    id: reflectionId,
                    role: 'render',
                    shader: refractionReflection,
                    entryPoints: ['refraction_screen_vs', 'refraction_reflection_fs'],
                    topology: 'triangle-list',
                    cullMode: 'none',
                    colorTargets: [{ format, blend: ADDITIVE }],
                    multisample: { count: samples },
                });
        }
        const id = `refraction_composite:${format}:${samples}${lit}`;
        if (id !== this.pipeline) {
            if (this.pipeline !== undefined) c.release(this.pipeline);
            this.pipeline = id;
            pipeline(id, refractionComposite, 'refraction_composite_fs');
        }
        const filteredId =
            denoised === undefined
                ? undefined
                : `refraction_composite_denoised:${format}:${samples}${lit}`;
        if (filteredId === this.denoisedPipeline) return;
        if (this.denoisedPipeline !== undefined) c.release(this.denoisedPipeline);
        this.denoisedPipeline = filteredId;
        if (filteredId !== undefined)
            pipeline(filteredId, refractionCompositeDenoised, 'refraction_composite_denoised_fs');
    }

    /** A vista do alvo da luz que chega, quando há (sem MSAA): zero ou um anexo. */
    private lightOf(slots: BoundFlow<RefractionCompositeSlots>['slots']): TextureViewSpec[] {
        return slots.light === undefined ? [] : [slots.light.view];
    }
}
