import { areaShadowReadSlots } from '../lighting/areaShadow/shaders';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type {
    EngineCore,
    Frame,
    IndirectBufferSpec,
    TextureViewSpec,
} from '../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { Flow } from '../../scene/flows/Flow';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type EntitiesSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
} from '../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { World } from '../../scene/world/World';
import { Camera } from '../scene/Camera';
import { Light } from '../scene/Light';
import { Sky } from '../scene/sky/Sky';
import { FogVolume } from './FogVolume';
import { Froxels } from './Froxels';
import { froxelAmbientGrid } from './schemas';
import {
    froxelAmbient,
    froxelDecide,
    froxelHistorySlot,
    froxelReachSlot,
    froxelInject,
    froxelIntegrate,
    froxelResolveFor,
    mediaResources as R,
} from './shaders';

/** Slots do estágio dos froxels. */
export interface FroxelSlots extends SlotMap {
    /** Os froxels da cena (inseridos pelos estágios padrão). */
    readonly froxels: SingletonSlot<false>;
    /** Os volumes de névoa. */
    readonly fogs: EntitiesSlot;
    /** A câmera ativa (a grade é dela). */
    readonly camera: SingletonSlot<true>;
    /** As matrizes das câmeras (o slot da ativa). */
    readonly cameras: PoolSlot<true>;
    /** O histórico dos froxels: um canal temporal (spec 037), alocado com a primeira névoa. */
    readonly froxelHistory: ChannelSlot<false>;
    /** O céu: com a tabela da perspectiva aérea escrita, a atmosfera entra na grade como meio (spec 041, R21). */
    readonly sky: SingletonSlot<true>;
    /** O alcance da câmera (spec 041, R21): a decisão do meio contínuo, escrita no fim do quadro anterior. */
    readonly froxelReach: ChannelSlot<false>;
    /** A sombra de área do quadro anterior (canais temporais): ela é traçada depois da névoa. */
    readonly areaShadowPoint: ChannelSlot<true>;
    readonly areaShadowOutput: ChannelSlot<true>;
    readonly areaShadowOutputB: ChannelSlot<true>;
}

const slots: FroxelSlots = {
    froxels: slot.singleton(Froxels.schema, {
        access: 'readWrite',
        descriptors: ['scatter', 'ambient', 'current', 'open', 'dispatch'],
    }),
    fogs: slot.entities({ all: [FogVolume] }),
    camera: slot.singleton(Camera.schema, { optional: true }),
    cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
    sky: slot.singleton(Sky.schema, { optional: true }),
    ...froxelHistorySlot,
    ...froxelReachSlot,
    ...areaShadowReadSlots,
};

type Ctx = TransitionContext<FroxelSlots>;

const compute = (id: string, shader: WgslModule, entry: string): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader,
    entryPoints: [entry],
});

const AMBIENT = compute('froxel_ambient', froxelAmbient, 'froxel_ambient_main');
const DECIDE = compute('froxel_decide', froxelDecide, 'froxel_decide_main');
const INTEGRATE = compute('froxel_integrate', froxelIntegrate, 'froxel_integrate_main');
/** Id do acúmulo no formato do histórico. */
const resolveId = (format: GPUTextureFormat): string => `froxel_resolve:${format}`;
/** Id da injeção composta com as funções de densidade de uma revisão. */
const injectId = (revision: number): string => `froxel_inject:${revision}`;
/** Os volumes da grade, a escrever antes da injeção. */
const GRIDS = ['scatter', 'current', 'history', 'ambient', 'reach', 'reachMax', 'open'] as const;

/**
 * FroxelFlow — a névoa dos `FogVolume` em froxels (spec 033, R12), depois do mapa de sombra e das sondas. Os
 * parâmetros do quadro e o buffer dos meios são do `FroxelFrameFlow`, que roda antes de quem os lê. A cada quadro: a
 * injeção em cada froxel (a extinção e a luz espalhada: as luzes com a sombra e o meio até
 * elas, o ambiente e a luz rebatida, a emissão), o acúmulo no histórico reprojetado recortado pela vizinhança do quadro
 * (T058), e a integração da frente para trás que o desenho lê (`scene_fog`). Nada é calculado na CPU por quadro (spec
 * 042): os registros dos volumes, as ligações, as funções de densidade e o que vem da cena nos parâmetros só são
 * refeitos quando um evento marca o estágio. As funções de densidade da cena são compostas na injeção; uma mudança no
 * conjunto prepara kernels novos, que entram quando compilam. Com um `Sky` cuja tabela da perspectiva aérea foi
 * escrita, a atmosfera entra na grade como meio (spec 041, R21: `scene_medium`, até o alcance da tabela; a tabela soma o
 * resto) — a grade existe então mesmo sem névoa. Sem névoa e sem céu, ou sem câmera, nada.
 */
export class FroxelFlow extends Flow<FroxelSlots, 'idle'> {
    readonly type = 'FroxelFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        // Só aloca: o rascunho do alcance é do estágio que o reduz, no fim do quadro.
        use.descriptor(Froxels.schema, 'reachMax', { previous: true }),
    ];
    readonly slots = slots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly core: EngineCore;
    private readonly world: World;
    private readonly resources: ResourceDirectory;
    private views: readonly (TextureViewSpec | undefined)[] = [];
    private prepared = false;
    private revision = 0;
    private injectRevision: number | undefined;
    private nextInjectRevision: number | undefined;
    private functionModules: readonly WgslModule[] = [];
    /** Os argumentos do despacho indireto da grade (spec 041, R21). */
    private dispatchBuffer: IndirectBufferSpec | undefined;
    /** Volumes de névoa no quadro (sem nenhum, a luz ambiente da grade grossa não é lida). */
    private fogCount = 0;
    /**
     * A cena da névoa espera ser refeita (os volumes, as funções de densidade, as ligações, o que vem da cena nos
     * parâmetros): só os eventos a marcam — e a validade das séries mudada, vista por comparação; o que ainda não está
     * pronto a mantém marcada.
     */
    private sceneDirty = true;
    /** As invocações da luz ambiente da grade grossa. */
    private ambientCells = 0;
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];
    /** O formato do histórico resolvido pela C2 (spec 037: a precisão do canal, com o recuo sem `float32-filterable`). */
    private historyFormat: GPUTextureFormat | undefined;
    private active = false;

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        this.world = ctx.world;
        this.resources = ctx.resources;
        // A cena da névoa muda com: os froxels, um volume, o céu ou as luzes enviados (os valores, a contagem), uma
        // função de densidade (o registro dela), um pool novo, um recurso que entra ou sai.
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (r instanceof Froxels || r instanceof FogVolume || r instanceof Sky)
                    this.sceneDirty = true;
            }),
            ctx.events.on('poolWritten', (e) => {
                if (e.schema.name === Light.schema.name) this.sceneDirty = true;
            }),
            ctx.events.on('poolCreated', () => {
                this.sceneDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.sceneDirty = true;
            }),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.sceneDirty = true;
            },
        };
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: a cena só com um evento.
                        if (this.sceneDirty) this.prepare(c);
                    },
                },
                slotsResolved: changed,
                entitiesChanged: changed,
                slotChanged: changed,
                slotLost: changed,
                // A injeção nova compilada entra no lugar da atual.
                pipelinesCompiled: changed,
                pipelineRejected: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: changed,
            },
        };
    }

    /** As grades no buffer dos meios, a luz ambiente, a injeção, o acúmulo e a integração, num passe. */
    dispatch(frame: Frame, bound: BoundFlow<FroxelSlots>): void {
        if (!this.active) return;
        const revision = this.readyInject(bound);
        const inject = revision === undefined ? undefined : bound.pipelines.get(injectId(revision));
        const integrate = bound.pipelines.get(INTEGRATE.id);
        const decide = bound.pipelines.get(DECIDE.id);
        const ambient = bound.pipelines.get(AMBIENT.id);
        const resolve =
            this.historyFormat === undefined
                ? undefined
                : bound.pipelines.get(resolveId(this.historyFormat));
        if (
            ambient?.role !== 'compute'
            || !ambient.ready
            || inject?.role !== 'compute'
            || !inject.ready
            || integrate?.role !== 'compute'
            || !integrate.ready
            || resolve?.role !== 'compute'
            || !resolve.ready
            || decide?.role !== 'compute'
            || !decide.ready
            || this.dispatchBuffer === undefined
        )
            return;
        const args = this.dispatchBuffer;
        const W = WORKGROUP_SIZE.value;
        const cells = this.ambientCells;
        const fogs = this.fogCount;
        frame.compute('FroxelFlow', (pass) => {
            // A decisão do quadro (spec 041, R21): o meio contínuo conta? Lida pelos kernels e pelo desenho.
            pass.bind.setPipeline(decide.spec);
            decide.bindTo(pass.bind);
            pass.dispatch.invocations(1, 1);
            // A luz ambiente da grade grossa só é lida onde há névoa dos volumes (a do meio contínuo vem com ele).
            if (fogs > 0) {
                pass.bind.setPipeline(ambient.spec);
                ambient.bindTo(pass.bind);
                pass.dispatch.invocations(cells, W);
            }
            // A injeção, o acúmulo e a integração pelos argumentos da decisão (nenhum grupo sem o meio nem névoa).
            pass.bind.setPipeline(inject.spec);
            inject.bindTo(pass.bind);
            pass.dispatch.workgroupsIndirect(args, 0);
            // O acúmulo com o recorte pela vizinhança do quadro (T058).
            pass.bind.setPipeline(resolve.spec);
            resolve.bindTo(pass.bind);
            pass.dispatch.workgroupsIndirect(args, 0);
            pass.bind.setPipeline(integrate.spec);
            integrate.bindTo(pass.bind);
            pass.dispatch.workgroupsIndirect(args, 16);
        });
        // A fatia do quadro do histórico foi escrita: o quadro seguinte a lê como a anterior (o canal gira).
        bound.slots.froxelHistory.written();
    }

    /** Solta as escutas. */
    override dispose(): void {
        for (const off of this.offs) off();
        super.dispose();
    }

    /** A cena da névoa, quando um evento a marca. */
    private prepare(c: Ctx): void {
        this.sceneDirty = false;
        const froxels = c.bound.slots.froxels.resource as Froxels;
        const fogs = c.bound.slots.fogs.entries;
        // A câmera ativa é do uniform dela (`active_camera`): o estágio só vê se há uma.
        const hasCamera = c.bound.slots.camera !== undefined;
        const sky = c.bound.slots.sky?.resource as Sky | undefined;
        // A atmosfera como meio (R21): com a tabela da câmera ativa escrita (o `SkyAerialFlow`, depois da grade nesta fase).
        const medium = sky !== undefined && sky.aerial && hasCamera;
        this.fogCount = fogs.length;
        this.active = (fogs.length > 0 || medium) && hasCamera;
        // As grades sob demanda: alocadas com a primeira névoa (ou o meio), antes de as contribuições lerem.
        if (fogs.length > 0 || medium)
            for (const id of GRIDS) this.resources.ensureAllocated(froxels, id);
        this.dispatchBuffer = this.resources.bufferOf(froxels, 'dispatch') as
            | IndirectBufferSpec
            | undefined;
        // A grade da luz ambiente que acompanha a do quadro (a dos `Froxels`, do perfil do `Renderer`).
        const am = froxelAmbientGrid(froxels.grid);
        this.ambientCells = am[0] * am[1] * am[2];
        if (fogs.length === 0 && !medium) return;
        const format = c.bound.slots.froxelHistory.format ?? 'rgba16float';
        if (format !== this.historyFormat) {
            // Outro formato do histórico (a precisão, realocada pela C2): o acúmulo que o escreve é outro.
            if (this.historyFormat !== undefined) c.release(resolveId(this.historyFormat));
            this.historyFormat = format;
            c.prepare(compute(resolveId(format), froxelResolveFor(format), 'froxel_resolve_main'));
        }
        this.resources.ensurePool(Light.schema);
        const views = (['scatter', 'ambient', 'current', 'open'] as const).map((id) =>
            c.bound.slots.froxels.textureViewOf(id),
        );
        if (views.some((v) => v === undefined)) {
            // As grades ainda por alocar: tenta de novo no próximo quadro.
            this.active = false;
            this.sceneDirty = true;
            return;
        }
        if (views.some((v, k) => v !== this.views[k])) {
            this.views = views;
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [R.scatterOut, views[0]!],
                    [R.ambientOut, views[1]!],
                    [R.currentOut, views[2]!],
                    [R.openOut, views[3]!],
                ]),
            );
            if (!this.prepared) {
                for (const p of [AMBIENT, INTEGRATE, DECIDE]) c.prepare(p);
                this.prepared = true;
            }
        }
        this.syncFunctions(c, froxels);
        // A injeção nova ainda compilando: o estágio segue marcado até ela entrar.
        if (this.nextInjectRevision !== undefined) this.sceneDirty = true;
    }

    /**
     * As injeções compostas com as funções de densidade que o estágio dos dados publicou nos `Froxels` (a publicação
     * envia os froxels, e o envio marca este estágio).
     */
    private syncFunctions(c: Ctx, froxels: Froxels): void {
        if (this.nextInjectRevision !== undefined) {
            if (c.bound.pipelines.get(injectId(this.nextInjectRevision))?.ready === true) {
                if (this.injectRevision !== undefined) c.release(injectId(this.injectRevision));
                this.injectRevision = this.nextInjectRevision;
                this.nextInjectRevision = undefined;
            }
        }
        const modules = froxels.densityFunctions.map((f) => f.module);
        const same =
            this.injectRevision !== undefined
            && modules.length === this.functionModules.length
            && modules.every((m, k) => m === this.functionModules[k]);
        if (same) return;
        this.functionModules = modules;
        const revision = ++this.revision;
        if (this.nextInjectRevision !== undefined) c.release(injectId(this.nextInjectRevision));
        c.prepare(
            compute(injectId(revision), froxels.withDensity(froxelInject), 'froxel_inject_main'),
        );
        if (this.injectRevision === undefined) this.injectRevision = revision;
        else this.nextInjectRevision = revision;
    }

    /** A revisão das injeções prontas: a nova assim que compila, senão a atual. */
    private readyInject(bound: BoundFlow<FroxelSlots>): number | undefined {
        const ready = (revision: number | undefined): boolean =>
            revision !== undefined
            && (() => {
                const p = bound.pipelines.get(injectId(revision));
                return p?.role === 'compute' && p.ready;
            })();
        if (ready(this.nextInjectRevision)) return this.nextInjectRevision;
        return ready(this.injectRevision) ? this.injectRevision : undefined;
    }
}
