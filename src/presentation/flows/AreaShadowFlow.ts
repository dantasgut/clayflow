import type { Frame } from '../../scene/contracts/gpu';
import type { Resource } from '../../scene/contracts/Resource';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { Flow } from '../../scene/flows/Flow';
import { FlowWork } from '../../scene/flows/FlowWork';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type TextureSlot,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { World } from '../../scene/world/World';
import { AreaShadow } from '../../elements/lighting/areaShadow/AreaShadow';
import {
    AREA_SHADOW_CHANNELS,
    AREA_SHADOW_TARGETS,
} from '../../elements/lighting/areaShadow/areaShadowSchema';
import {
    areaShadow,
    areaShadowResources,
    AreaShadowParamsSchema,
    areaShadowReadSlots,
    areaShadowSlots,
} from '../../elements/lighting/areaShadow/shaders';
import { lightStateSlot } from '../../elements/scene/lightState/shaders';
import { RayScene } from '../../elements/raytrace/RayScene';
import { Camera } from '../../elements/scene/Camera';
import { Light } from '../../elements/scene/Light';
import { FrameTargets } from '../app/FrameTargets';

/** Slots da sombra das luzes de área. */
export interface AreaShadowSlots extends SlotMap {
    /** O `AreaShadow` da cena (sem ele, nada). */
    readonly areaShadow: SingletonSlot<true>;
    /** A média no tempo e o ponto com os quadros (canais temporais, spec 037). */
    readonly areaShadowAccumulated: ChannelSlot<true>;
    readonly areaShadowAccumulatedB: ChannelSlot<true>;
    readonly areaShadowHistory: ChannelSlot<true>;
    /** O ponto e a fração filtrada (canais temporais): a fatia do quadro, que o desenho seguinte lê como anterior. */
    readonly areaShadowPoint: ChannelSlot<true>;
    readonly areaShadowOutput: ChannelSlot<true>;
    readonly areaShadowOutputB: ChannelSlot<true>;
    /** O estado das fontes da cena (spec 042): a mudança de cada luz, lida na média temporal. */
    readonly lightState: ChannelSlot<false>;
    /** A profundidade da cena deste quadro. */
    readonly sceneDepth: TextureSlot<true>;
    /** A câmera ativa e o pool das matrizes. */
    readonly camera: SingletonSlot<true>;
    readonly cameras: PoolSlot<true>;
    /** O pool das luzes (o retângulo de cada luz de área). */
    readonly lights: PoolSlot<true>;
    /** A estrutura de raios da cena. */
    readonly rays: SingletonSlot<true>;
    readonly work: WorkSlot<AreaShadowWork>;
}

const PARAMS = 'area_shadow_params';

/** Resource de trabalho: os parâmetros do quadro. */
class AreaShadowWork extends FlowWork {
    static readonly schema = new StructSchema('AreaShadowWork', {});
    constructor() {
        super();
        this.use({
            descriptors: () => [
                { id: PARAMS, role: 'uniform', schema: AreaShadowParamsSchema, upload: 'never' },
            ],
        });
    }
}

type Ctx = TransitionContext<AreaShadowSlots>;

const R = areaShadowResources;
/** Quadros da média temporal da sombra de uma luz que está mudando, e por quantos quadros depois da última mudança. */
const MOVING_HISTORY = 2;
const MOVING_FRAMES = 4;
const TEMPORAL = 'area_shadow:temporal';
const ATROUS_A = 'area_shadow:atrous_a';
const ATROUS_B = 'area_shadow:atrous_b';

/**
 * AreaShadowFlow — a sombra das luzes de área por raios (spec 013, R5). Depois do desenho, a meia resolução: da
 * profundidade da cena deste quadro, um raio por texel e por luz a um ponto sorteado no retângulo
 * (`area_shadow_trace`); a média no tempo pelo ponto de mundo, nos canais temporais do `AreaShadow`
 * (`area_shadow_temporal`); e duas passadas do filtro guiado (`area_shadow_atrous_*`) até `output`, que o desenho do
 * quadro seguinte lê pelo ponto de mundo de cada fragmento. Sem `AreaShadow` na cena (nenhuma luz de área com sombra),
 * sem câmera, sem profundidade ou sem a estrutura de raios, nada é gravado.
 */
export class AreaShadowFlow extends Flow<AreaShadowSlots, 'idle'> {
    readonly type = 'AreaShadowFlow';
    readonly slots: AreaShadowSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly world: World;
    private readonly work = new AreaShadowWork();
    /** O pipeline do traçado preparado (pelas amostras da profundidade) e se os do filtro já foram pedidos. */
    private trace: string | undefined;
    private filtered = false;
    /** O que está ligado (outros = religa). */
    private bound: readonly unknown[] = [];
    private active = false;
    /** Os grupos de 8 × 8 texels dos alvos (meia resolução). */
    private groupsX = 0;
    private groupsY = 0;
    /**
     * As luzes, os parâmetros, as ligações e os pipelines esperam ser refeitos: só os eventos os marcam (a sombra de
     * área enviada, os slots, a tela, um pool realocado, um recurso que entra ou sai) — e a profundidade da cena ou a
     * lista das luzes trocadas, vistas por comparação; o que ainda não foi alocado os mantém marcados. A posição da
     * sequência do sorteio é do relógio da cena, lido pelo kernel (`time.frame`).
     */
    private setupDirty = true;
    private seenDepth: unknown;
    private seenLights: unknown;
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        this.world = ctx.world;
        const work = this.work;
        this.slots = {
            areaShadow: slot.singleton(AreaShadow.schema, {
                optional: true,
                access: 'write',
                descriptors: AREA_SHADOW_TARGETS,
            }),
            ...areaShadowSlots,
            ...areaShadowReadSlots,
            ...lightStateSlot,
            // A profundidade dos opacos e dos sprites, antes de o vidro ser composto por cima.
            sceneDepth: slot.texture(FrameTargets.schema, 'depth', {
                optional: true,
                access: 'read',
                after: ['ForwardFlow', 'ParticleFlow'],
            }),
            camera: slot.singleton(Camera.schema, { optional: true }),
            cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
            lights: slot.pool(Light.schema.name, { optional: true }),
            rays: slot.singleton(RayScene.schema, { optional: true }),
            work: slot.work(() => work),
        };
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                if (e.payload.resource instanceof AreaShadow) this.setupDirty = true;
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
                slotsResolved: changed,
                slotChanged: changed,
                poolReallocated: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                canvasReconfigured: changed,
                entitiesChanged: changed,
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: só com um evento, ou com a profundidade da cena ou a lista das luzes trocadas.
                        const s = c.bound.slots;
                        if (
                            s.sceneDepth?.view !== this.seenDepth
                            || (s.areaShadow?.resource as AreaShadow | undefined)?.lights
                                !== this.seenLights
                        )
                            this.setupDirty = true;
                        if (this.setupDirty) this.active = this.prepare(c);
                    },
                },
            },
        };
    }

    /** Solta as escutas. */
    override dispose(): void {
        for (const off of this.offs) off();
        super.dispose();
    }

    /** O traçado, a média no tempo e as duas passadas do filtro. */
    dispatch(frame: Frame, bound: BoundFlow<AreaShadowSlots>): void {
        if (!this.active || this.trace === undefined) return;
        // Os pipelines prontos agora, pelo nome (o motor não avisa quando um perde as fontes).
        const trace = bound.pipelines.get(this.trace);
        const temporal = bound.pipelines.get(TEMPORAL);
        const atrousA = bound.pipelines.get(ATROUS_A);
        const atrousB = bound.pipelines.get(ATROUS_B);
        if (
            trace?.role !== 'compute'
            || !trace.ready
            || temporal?.role !== 'compute'
            || !temporal.ready
            || atrousA?.role !== 'compute'
            || !atrousA.ready
            || atrousB?.role !== 'compute'
            || !atrousB.ready
        )
            return;
        const x = this.groupsX;
        const y = this.groupsY;
        const run = (label: string, p: typeof trace): void => {
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind);
                pass.dispatch.workgroups(x, y);
            });
        };
        run('AreaShadowFlow.trace', trace);
        run('AreaShadowFlow.temporal', temporal);
        // O que o quadro seguinte lê como histórico: a média sem o filtro espacial e o ponto com os quadros.
        bound.slots.areaShadowAccumulated?.written();
        bound.slots.areaShadowAccumulatedB?.written();
        bound.slots.areaShadowHistory?.written();
        run('AreaShadowFlow.atrous_a', atrousA);
        run('AreaShadowFlow.atrous_b', atrousB);
        // O que o desenho e a névoa do quadro seguinte leem como a fatia anterior.
        bound.slots.areaShadowPoint?.written();
        bound.slots.areaShadowOutput?.written();
        bound.slots.areaShadowOutputB?.written();
    }

    /**
     * Quando um evento marca o estágio: aloca os alvos, escreve os parâmetros (as luzes e os quadros da média), liga as
     * fontes e pede os pipelines. Devolve se há o que traçar; o que ainda não foi alocado mantém o estágio marcado.
     */
    private prepare(c: Ctx): boolean {
        this.setupDirty = false;
        const s = c.bound.slots;
        const shadow = s.areaShadow?.resource as AreaShadow | undefined;
        const depth = s.sceneDepth;
        const camera = s.camera?.resource;
        this.seenDepth = depth?.view;
        this.seenLights = shadow?.lights;
        if (shadow === undefined || depth === undefined || camera === undefined) return false;
        if (s.rays === undefined || s.lights === undefined) return false;
        const lightSlots: number[] = [];
        for (const light of shadow.lights) {
            const id = this.world.entityIdOfResource(light);
            const at = id === undefined ? undefined : s.lights.slotOf(id);
            // A luz ainda sem slot: o canal dela fica sem traçado neste quadro (os seguintes não mudam de canal).
            if (at === undefined) {
                this.setupDirty = true;
                return false;
            }
            lightSlots.push(at);
        }
        if (lightSlots.length === 0) return false;
        for (const id of [...AREA_SHADOW_TARGETS, ...AREA_SHADOW_CHANNELS])
            this.resources.ensureAllocated(shadow, id);
        const view = (r: Resource, id: string): BindingSource | undefined =>
            this.resources.textureViewOf(r, id);
        const [traced, work, tracedB, workB] = AREA_SHADOW_TARGETS.map((id) => view(shadow, id));
        const params = this.resources.bufferOf(this.work, PARAMS);
        if (
            traced === undefined
            || work === undefined
            || tracedB === undefined
            || workB === undefined
            || params === undefined
        ) {
            // Os alvos ainda por alocar: tenta de novo no próximo quadro.
            this.setupDirty = true;
            return false;
        }
        const size = this.resources.textureOf(shadow, 'traced');
        if (
            s.areaShadowAccumulated === undefined
            || s.areaShadowAccumulatedB === undefined
            || s.areaShadowHistory === undefined
            || s.areaShadowPoint === undefined
            || s.areaShadowOutput === undefined
            || s.areaShadowOutputB === undefined
            || size === undefined
        ) {
            this.setupDirty = true;
            return false;
        }
        this.groupsX = Math.ceil(size.width / 8);
        this.groupsY = Math.ceil(size.height / 8);
        this.resources.writeNow(
            this.work,
            PARAMS,
            AreaShadowParamsSchema.pack({
                _pad1: 0,
                count: lightSlots.length,
                _pad2: 0,
                _pad0: 0,
                lights: [0, 1, 2, 3].map((k) => lightSlots[k] ?? 0),
                lights_b: [4, 5, 6, 7].map((k) => lightSlots[k] ?? 0),
                // Os quadros da média; os da luz que muda e por quantos quadros depois (a mudança de cada luz é lida na
                // GPU, do estado das fontes: `area_shadow_temporal.wgsl`).
                history: [shadow.data.history_max, MOVING_HISTORY, MOVING_FRAMES, 0],
            }),
        );
        const multisampled = (depth.texture.sampleCount ?? 1) > 1;
        const sources = [depth.view, params, traced, work, tracedB, workB, multisampled];
        if (sources.some((v, k) => v !== this.bound[k])) {
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [multisampled ? R.depthMs : R.depth, depth.view],
                    [R.params, params as BindingSource],
                    [R.tracedOut, traced],
                    [R.traced, traced],
                    [R.workOut, work],
                    [R.work, work],
                    [R.tracedOutB, tracedB],
                    [R.tracedB, tracedB],
                    [R.workOutB, workB],
                    [R.workB, workB],
                ]),
            );
            this.bound = sources;
        }
        const id = `area_shadow:trace:${multisampled ? 'ms' : '1'}`;
        if (id !== this.trace) {
            if (this.trace !== undefined) c.release(this.trace);
            this.trace = id;
            c.prepare({
                id,
                role: 'compute',
                shader: multisampled ? areaShadow.traceMs : areaShadow.trace,
                entryPoints: ['area_shadow_trace_main'],
            });
        }
        if (!this.filtered) {
            this.filtered = true;
            c.prepare({
                id: TEMPORAL,
                role: 'compute',
                shader: areaShadow.temporal,
                entryPoints: ['area_shadow_temporal_main'],
            });
            c.prepare({
                id: ATROUS_A,
                role: 'compute',
                shader: areaShadow.atrousA,
                entryPoints: ['area_shadow_atrous_a_main'],
            });
            c.prepare({
                id: ATROUS_B,
                role: 'compute',
                shader: areaShadow.atrousB,
                entryPoints: ['area_shadow_atrous_b_main'],
            });
        }
        return true;
    }
}
