import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { Frame, RenderTarget } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { Flow } from '../../scene/flows/Flow';
import {
    slot,
    type ChannelSlot,
    type SingletonSlot,
    type SlotMap,
    type TextureSlot,
} from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { Refraction } from '../../elements/lighting/refraction/Refraction';
import {
    refractionHitSlots,
    refractionSignalSlots,
    refractionMotion,
    refractionResources as R,
} from '../../elements/lighting/refraction/shaders';
import { TemporalAntialiasing } from '../../elements/scene/TemporalAntialiasing';
import { lightStateSlot } from '../../elements/scene/lightState/shaders';
import { FrameTargets } from '../app/FrameTargets';

/** Slots do movimento da refração. */
export interface RefractionMotionSlots extends SlotMap {
    /** A refração da cena (o pedido e o ponto que cada pixel com pedido mostra). */
    readonly refraction: SingletonSlot<false>;
    /**
     * Vetores de movimento (`FrameTargets.motion`): só existem sem MSAA. Opcional — sem eles o estágio não roda (um
     * slot obrigatório deixaria o motor pendente, e `whenReady` sem resposta, em toda cena com MSAA).
     */
    readonly motion: TextureSlot<true>;
    /** A máscara reativa (`FrameTargets.reactive`, também só sem MSAA): onde o histórico recomeça. */
    readonly reactive: TextureSlot<true>;
    /** O antisserrilhado da cena: só o temporal lê os vetores. */
    readonly antialiasing: SingletonSlot<true>;
    /** O ponto mostrado, série temporal (spec 037): o de agora e o do quadro anterior. */
    readonly refractionHit: ChannelSlot<true>;
    /** O estado das fontes da cena (spec 042): se as luzes mudaram há pouco. */
    readonly lightState: ChannelSlot<false>;
    /** O sinal da refração, séries temporais (spec 037; spec 042, T047): a fatia de agora pelo canal. */
    readonly refractionRadiance: ChannelSlot<true>;
    readonly refractionAlbedo: ChannelSlot<true>;
    readonly refractionNoise: ChannelSlot<true>;
}

type Ctx = TransitionContext<RefractionMotionSlots>;

/** Só os canais ba do alvo de movimento (`GPUColorWrite.BLUE | GPUColorWrite.ALPHA`): o rg é o da superfície. */
const BEHIND_ONLY = 0x4 | 0x8;

/**
 * RefractionMotionFlow — movimento do que a refração mostra (spec 034, R3, T044a).
 *
 * Na fase `forward`, depois do traçado (`RefractionFlow`), do filtro dele e da composição, antes da água: um triângulo
 * de tela cheia escreve, em cada pixel com pedido, o vetor de "o que está atrás" (ba do alvo `motion`) — onde estava,
 * no quadro anterior, o ponto que o caminho traçado do pixel achou (`Refraction.hit`), pelas matrizes de mundo do
 * objeto atingido e pelas duas câmeras. Sem ele, o ba sob o vidro era o do opaco atrás na linha reta, não o do conteúdo
 * refratado ou refletido. E, como a lente desloca e inverte a imagem do que está atrás e o pixel também mostra caminhos
 * secundários, a máscara reativa (`FrameTargets.reactive`, limpa pela resolução temporal que a lê; mistura pelo
 * máximo com o que outros estágios marcam): onde o gradiente temporal da refração (`Refraction.gradient`) diz que a cena
 * mudou em volta do pixel, a resolução temporal recomeça o histórico. Só com o antisserrilhado temporal; no quadro em
 * que o traçado não produziu, nada. O traçado não sabe de movimento.
 */
export class RefractionMotionFlow extends Flow<RefractionMotionSlots, 'idle'> {
    readonly type = 'RefractionMotionFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.descriptor(Refraction.schema, 'request'),
        use.descriptor(Refraction.schema, 'gradient'),
        // Se o traçado produziu a radiância neste quadro.
        use.descriptor(Refraction.schema, 'radiance'),
    ];
    readonly slots: RefractionMotionSlots = {
        refraction: slot.singleton(Refraction.schema),
        motion: slot.texture(FrameTargets.schema, 'motion', {
            optional: true,
            access: 'readWrite',
            after: ['ForwardFlow', 'ParticleFlow'],
        }),
        reactive: slot.texture(FrameTargets.schema, 'reactive', {
            optional: true,
            access: 'readWrite',
        }),
        antialiasing: slot.singleton(TemporalAntialiasing.schema, { optional: true }),
        ...refractionHitSlots,
        ...refractionSignalSlots,
        ...lightStateSlot,
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    /** Pipeline preparado. */
    private pipeline: string | undefined;
    /** Fontes ligadas (outras = religa: redimensionamento). */
    private bound: readonly unknown[] = [];

    constructor(ctx: FlowContext) {
        super();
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
                        // Sem o temporal ou sem a radiância traçada neste quadro, nenhum pixel recomeça por aqui: o
                        // estágio para (spec 043).
                        const aa = c.bound.slots.antialiasing?.resource as
                            | TemporalAntialiasing
                            | undefined;
                        const refraction = c.bound.slots.refraction.resource;
                        if (
                            aa?.mode !== 'temporal'
                            || !this.resources.isProduced(refraction, 'radiance')
                        )
                            c.idle();
                    },
                },
            },
        };
    }

    /** Escreve o movimento e a máscara reativa dos pixels com pedido. */
    dispatch(frame: Frame, bound: BoundFlow<RefractionMotionSlots>): void {
        const motion = bound.slots.motion;
        const mask = bound.slots.reactive;
        if (this.pipeline === undefined || motion === undefined || mask === undefined) return;
        // A máscara é limpa pela resolução temporal que a lê (`PostFlow`); aqui o máximo com o que outro estágio marcou.
        const reactive = { view: mask.view, loadOp: 'load' as const, storeOp: 'store' as const };
        const prepared = bound.pipelines.get(this.pipeline);
        const color = { view: motion.view, loadOp: 'load' as const, storeOp: 'store' as const };
        if (prepared?.role !== 'render' || !prepared.ready) return;
        const target: RenderTarget = { colorAttachments: [color, reactive] };
        frame.render(target, 'RefractionMotionFlow', (pass) => {
            pass.bind.setPipeline(prepared.spec);
            prepared.bindTo(pass.bind);
            pass.draw.vertices(3);
        });
    }

    /**
     * Com o antisserrilhado temporal: aloca o gradiente temporal da refração, liga o pedido, o ponto mostrado e o
     * gradiente (quando mudam) e prepara o pipeline.
     */
    private prepare(c: Ctx): void {
        const refraction = c.bound.slots.refraction.resource;
        const aa = c.bound.slots.antialiasing?.resource as TemporalAntialiasing | undefined;
        if (
            aa?.mode !== 'temporal'
            || this.resources.textureOf(refraction, 'request') === undefined
        )
            return;
        // A máscara lê a mudança da cena: com o gradiente alocado, o traçado o mede. O ponto mostrado, o de agora e o
        // anterior, vem pelo canal dele.
        this.resources.ensureAllocated(refraction, 'gradient');
        // A marca de movimento de agora (alfa do albedo) vem pelo canal do sinal.
        const views = (['request', 'gradient'] as const).map((id) =>
            this.resources.textureViewOf(refraction, id),
        );
        const [request, gradient] = views;
        if (request === undefined || gradient === undefined) return;
        if (views.some((v, k) => v !== this.bound[k])) {
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [R.request, request],
                    [R.gradient, gradient],
                ]),
            );
            this.bound = views;
        }
        if (this.pipeline !== undefined) return;
        this.pipeline = 'refraction_motion';
        c.prepare({
            id: this.pipeline,
            role: 'render',
            shader: refractionMotion,
            entryPoints: ['refraction_screen_vs', 'refraction_motion_fs'],
            topology: 'triangle-list',
            cullMode: 'none',
            colorTargets: [
                { format: 'rgba16float', writeMask: BEHIND_ONLY },
                {
                    format: 'r8unorm',
                    blend: {
                        color: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
                        alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
                    },
                },
            ],
        });
    }
}
