import { AreaShadow } from '../lighting/areaShadow/AreaShadow';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type {
    AnyBufferSpec,
    EngineCore,
    Frame,
    IndirectBufferSpec,
    TextureViewSpec,
} from '../../scene/contracts/gpu';
import type { CompositeFunction } from '../../scene/contracts/ExtensionFunction';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { Flow } from '../../scene/flows/Flow';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type EntitiesSlot,
    type EntityEntry,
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
import { splitPosition } from '../../scene/descriptors/blockPosition';
import { FogVolume } from './FogVolume';
import { Froxels } from './Froxels';
import { FROXEL_NEAR, FroxelsSchema, froxelAmbientGrid } from './schemas';
import {
    froxelAmbient,
    froxelDecide,
    froxelFrame,
    froxelFrameSlot,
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
    /** A série do registro do quadro (spec 042): o kernel escreve a fatia do quadro e lê a do anterior. */
    readonly froxelFrame: ChannelSlot<false>;
    /** O histórico dos froxels: um canal temporal (spec 037), alocado com a primeira névoa. */
    readonly froxelHistory: ChannelSlot<false>;
    /** O céu: com a tabela da perspectiva aérea escrita, a atmosfera entra na grade como meio (spec 041, R21). */
    readonly sky: SingletonSlot<true>;
    /** O alcance da câmera (spec 041, R21): a decisão do meio contínuo, escrita no fim do quadro anterior. */
    readonly froxelReach: ChannelSlot<false>;
}

const slots: FroxelSlots = {
    froxels: slot.singleton(Froxels.schema, {
        access: 'readWrite',
        descriptors: [
            'frameParams',
            'media',
            'scatter',
            'ambient',
            'current',
            'state',
            'open',
            'dispatch',
        ],
    }),
    fogs: slot.entities({ all: [FogVolume] }),
    camera: slot.singleton(Camera.schema, { optional: true }),
    cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
    sky: slot.singleton(Sky.schema, { optional: true }),
    ...froxelHistorySlot,
    ...froxelReachSlot,
    ...froxelFrameSlot,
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
/** O kernel dos parâmetros do quadro e os bytes do registro. */
const FRAME = compute('froxel_frame', froxelFrame, 'froxel_frame_main');
const FRAME_BYTES = FroxelsSchema.stride;
const INTEGRATE = compute('froxel_integrate', froxelIntegrate, 'froxel_integrate_main');
/** Id do acúmulo no formato do histórico. */
const resolveId = (format: GPUTextureFormat): string => `froxel_resolve:${format}`;
/** Id da injeção composta com as funções de densidade de uma revisão. */
const injectId = (revision: number): string => `froxel_inject:${revision}`;
/** vec4f de um registro de volume no buffer dos meios. */
const RECORD_VEC4 = 8;
/** Os volumes da grade, a escrever antes da injeção. */
const GRIDS = [
    'scatter',
    'current',
    'history',
    'ambient',
    'reach',
    'reachMax',
    'state',
    'open',
] as const;

/** Cópia de uma grade de densidade para o buffer dos meios (no início do quadro). */
interface GridCopy {
    readonly buffer: AnyBufferSpec;
    readonly bytes: number;
    readonly offset: number;
}

/**
 * FroxelFlow — a névoa dos `FogVolume` em froxels (spec 033, R12), depois do mapa de sombra e das sondas. A cada quadro:
 * os parâmetros do quadro montados na GPU (`media_froxel_frame.wgsl`: a última fatia pela câmera ativa, a sequência das
 * amostras, o tempo e a validade do histórico) e copiados para o uniforme, as grades no buffer dos meios (copiadas,
 * que a GPU pode escrever), a injeção em cada froxel (a extinção e a luz espalhada: as luzes com a sombra e o meio até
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
        use.resource(FogVolume, 'grid'),
        use.descriptor(Froxels.schema, 'params'),
        // Só aloca: o rascunho do alcance é do estágio que o reduz, no fim do quadro.
        use.descriptor(Froxels.schema, 'reachMax', { previous: true }),
        // A sombra de área é traçada depois da névoa: ela lê a do quadro anterior (sem série).
        use.descriptor(AreaShadow.schema, 'output', { previous: true }),
        use.descriptor(AreaShadow.schema, 'output_b', { previous: true }),
        use.descriptor(AreaShadow.schema, 'point', { previous: true }),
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
    private mediaWritten = '';
    private mediaBuffer: AnyBufferSpec | undefined;
    /** Os argumentos do despacho indireto da grade (spec 041, R21). */
    private dispatchBuffer: IndirectBufferSpec | undefined;
    private grids: GridCopy[] = [];
    /** Volumes de névoa no quadro (sem nenhum, a luz ambiente da grade grossa não é lida). */
    private fogCount = 0;
    /**
     * A cena da névoa espera ser refeita (os volumes, as funções de densidade, as ligações, o que vem da cena nos
     * parâmetros): só os eventos a marcam — e a validade das séries mudada, vista por comparação; o que ainda não está
     * pronto a mantém marcada.
     */
    private sceneDirty = true;
    /** O que foi escrito nos parâmetros: o texto do registro e a validade das séries. */
    private written = '';
    private writtenHistory = false;
    private writtenReach = false;
    /** O uniforme dos shaders e o que já recebeu o que vem da cena (antes do primeiro registro do kernel). */
    private target: AnyBufferSpec | undefined;
    private seeded: AnyBufferSpec | undefined;
    /** As invocações da luz ambiente da grade grossa. */
    private ambientCells = 0;
    /** Os pools dos registros das funções de densidade. */
    private readonly functionPools = new Set<string>();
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
                const name = e.schema.name;
                if (name === Light.schema.name || this.functionPools.has(name))
                    this.sceneDirty = true;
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
                        // Nada por quadro: a cena só com um evento; a validade das séries, por comparação.
                        const s = c.bound.slots;
                        if (
                            (s.froxelHistory.age(1) === 1) !== this.writtenHistory
                            || (s.froxelReach.age(1) === 1) !== this.writtenReach
                        )
                            this.sceneDirty = true;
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
        const params = bound.pipelines.get(FRAME.id);
        const record = bound.slots.froxelFrame.buffer(0);
        const target = this.target;
        if (
            params?.role !== 'compute'
            || !params.ready
            || record === undefined
            || target === undefined
            || ambient?.role !== 'compute'
            || !ambient.ready
            || inject?.role !== 'compute'
            || !inject.ready
            || integrate?.role !== 'compute'
            || !integrate.ready
            || resolve?.role !== 'compute'
            || !resolve.ready
            || decide?.role !== 'compute'
            || !decide.ready
            || this.mediaBuffer === undefined
            || this.dispatchBuffer === undefined
        )
            return;
        const args = this.dispatchBuffer;
        for (const g of this.grids) frame.copy(g.buffer, this.mediaBuffer, g.bytes, 0, g.offset);
        const W = WORKGROUP_SIZE.value;
        const cells = this.ambientCells;
        const fogs = this.fogCount;
        // Os parâmetros do quadro (a última fatia pela câmera, a sequência, o tempo, a validade do histórico) e a cópia
        // deles para o uniforme que os shaders leem.
        frame.compute('FroxelFlow.frame', (pass) => {
            pass.bind.setPipeline(params.spec);
            params.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
        });
        frame.copy(record, target, FRAME_BYTES);
        bound.slots.froxelFrame.written();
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
        froxels.setActive(fogs.length > 0);
        froxels.setMedium(medium);
        this.dispatchBuffer = this.resources.bufferOf(froxels, 'dispatch') as
            | IndirectBufferSpec
            | undefined;
        sky?.setNear(medium);
        this.target = this.resources.bufferOf(froxels, 'frameParams');
        // A grade da luz ambiente que acompanha a do quadro (a dos `Froxels`, do perfil do `Renderer`).
        const am = froxelAmbientGrid(froxels.grid);
        this.ambientCells = am[0] * am[1] * am[2];
        this.writeParams(
            c,
            froxels,
            fogs.length,
            medium && sky !== undefined ? sky.mediumRange : 0,
        );
        if (fogs.length === 0 && !medium) return;
        const format = c.bound.slots.froxelHistory.format ?? 'rgba16float';
        if (format !== this.historyFormat) {
            // Outro formato do histórico (a precisão, realocada pela C2): o acúmulo que o escreve é outro.
            if (this.historyFormat !== undefined) c.release(resolveId(this.historyFormat));
            this.historyFormat = format;
            c.prepare(compute(resolveId(format), froxelResolveFor(format), 'froxel_resolve_main'));
        }
        this.resources.ensurePool(Light.schema);
        const views = (['scatter', 'ambient', 'current', 'state', 'open'] as const).map((id) =>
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
                    [R.stateOut, views[3]!],
                    [R.openOut, views[4]!],
                ]),
            );
            if (!this.prepared) {
                for (const p of [AMBIENT, INTEGRATE, DECIDE, FRAME]) c.prepare(p);
                this.prepared = true;
            }
        }
        this.syncFunctions(
            c,
            froxels,
            fogs.map((e) => e.get(FogVolume)),
        );
        this.writeMedia(froxels, fogs);
        // A injeção nova ainda compilando: o estágio segue marcado até ela entrar.
        if (this.nextInjectRevision !== undefined || this.mediaBuffer === undefined)
            this.sceneDirty = true;
    }

    /** As funções de densidade dos volumes (uma por código), publicadas nos `Froxels`, e as injeções compostas com elas. */
    private syncFunctions(c: Ctx, froxels: Froxels, fogs: readonly FogVolume[]): void {
        if (this.nextInjectRevision !== undefined) {
            if (c.bound.pipelines.get(injectId(this.nextInjectRevision))?.ready === true) {
                if (this.injectRevision !== undefined) c.release(injectId(this.injectRevision));
                this.injectRevision = this.nextInjectRevision;
                this.nextInjectRevision = undefined;
            }
        }
        const list: CompositeFunction[] = [];
        this.functionPools.clear();
        for (const fog of fogs) {
            const schema = fog.densityFunction?.getDescriptors()[0]?.schema;
            if (schema !== undefined) this.functionPools.add(schema.name);
            const composite = fog.densityFunction?.composite;
            if (composite !== undefined && !list.some((f) => f.module === composite.module))
                list.push(composite);
        }
        const modules = list.map((f) => f.module);
        const same =
            this.injectRevision !== undefined
            && modules.length === this.functionModules.length
            && modules.every((m, k) => m === this.functionModules[k]);
        if (same) return;
        this.functionModules = modules;
        froxels.setDensityFunctions(list);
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

    /**
     * O buffer dos meios: o cabeçalho, um registro por volume (o índice da função na composição e o slot do registro
     * dela, o primeiro valor da grade) e o lugar das grades (copiadas a cada quadro). Escrito só quando muda.
     */
    private writeMedia(froxels: Froxels, fogs: readonly EntityEntry[]): void {
        const records = 1 + fogs.length * RECORD_VEC4;
        let words = records * 4;
        const grids: { fog: FogVolume; first: number; count: number }[] = [];
        for (const e of fogs) {
            const fog = e.get(FogVolume);
            const count = fog.data.grid.length;
            if (count === 0) continue;
            grids.push({ fog, first: words, count });
            words += Math.ceil(count / 4) * 4;
        }
        const grew = froxels.reserve(Math.max(1, words / 4));
        const buffer = this.resources.bufferOf(froxels, 'media');
        if (buffer === undefined) {
            this.mediaBuffer = undefined;
            return;
        }
        const f = new Float32Array(records * 4);
        const u = new Uint32Array(f.buffer);
        u[0] = fogs.length;
        fogs.forEach((e, k) => {
            const fog = e.get(FogVolume);
            const d = fog.data;
            const b = (1 + k * RECORD_VEC4) * 4;
            const fn = fog.densityFunction;
            const index =
                fn?.composite === undefined
                    ? 0
                    : this.functionModules.indexOf(fn.composite.module) + 1;
            const fnSlot =
                fn === undefined
                    ? 0
                    : (this.resources.poolSlotOf(fn.getDescriptors()[0]!.schema!.name, e.entityId)
                      ?? 0);
            // O centro em duas partes (spec 044): a parte local no centro, o bloco nas palavras livres (w da forma, z e
            // w das referências); a GPU leva ao referencial da câmera pela diferença exata.
            const local = [0, 0, 0, 0];
            const block = [0, 0, 0, 0];
            splitPosition(d.center, local, block);
            u.set([d.shape, d.density, Math.max(index, 0), block[0]! >>> 0], b);
            f.set([local[0]!, local[1]!, local[2]!, d.edge], b + 4);
            f.set([d.extent[0]!, d.extent[1]!, d.extent[2]!, 0], b + 8);
            f.set([d.extinction, d.anisotropy, 0, 0], b + 12);
            f.set([d.albedo[0]!, d.albedo[1]!, d.albedo[2]!, 1], b + 16);
            f.set([d.emission[0]!, d.emission[1]!, d.emission[2]!, 0], b + 20);
            u.set([d.gridSize[0]!, d.gridSize[1]!, d.gridSize[2]!, 0], b + 24);
            u.set(
                [
                    fnSlot,
                    grids.find((g) => g.fog === fog)?.first ?? 0,
                    block[1]! >>> 0,
                    block[2]! >>> 0,
                ],
                b + 28,
            );
        });
        this.grids = [];
        for (const g of grids) {
            const src = this.resources.bufferOf(g.fog, 'grid');
            if (src !== undefined)
                this.grids.push({ buffer: src, bytes: g.count * 4, offset: g.first * 4 });
        }
        // O buffer novo (realocado) recebe tudo de novo; senão, só quando os registros mudam.
        const key = u.join(',');
        const fresh = buffer !== this.mediaBuffer || grew;
        this.mediaBuffer = buffer;
        if (!fresh && key === this.mediaWritten) return;
        this.mediaWritten = key;
        this.resources.writeNow(froxels, 'media', f);
    }

    /**
     * O que vem da cena nos parâmetros (`params`): a grade, o plano próximo, o alcance do meio contínuo (`range` m; 0
     * sem ele), se a grade está em uso, as contagens e a validade das séries (bit 0: a fatia anterior do histórico foi
     * escrita no quadro anterior; bit 1: a do alcance). A última fatia, a sequência das amostras, o tempo e a validade
     * do histórico são do kernel. Escrito só quando muda — a escrita envia os froxels, e o envio marca o estágio de novo.
     */
    private writeParams(c: Ctx, froxels: Froxels, fogs: number, range: number): void {
        const history = c.bound.slots.froxelHistory.age(1) === 1;
        const reach = c.bound.slots.froxelReach.age(1) === 1;
        this.writtenHistory = history;
        this.writtenReach = reach;
        const record: Record<string, number[]> = {
            grid: [froxels.grid[0], froxels.grid[1], froxels.grid[2], 0],
            // Do kernel: a última fatia (y) e o logaritmo da razão (z); daqui, o alcance do meio contínuo em y.
            depth: [FROXEL_NEAR, range, 0, this.active ? 1 : 0],
            frame: [0, 0, 0, 0],
            counts: [
                fogs,
                this.resources.poolCount(Light.schema.name),
                0,
                (history ? 1 : 0) | (reach ? 2 : 0),
            ],
        };
        const text = JSON.stringify(record);
        if (text === this.written) return;
        this.written = text;
        froxels.data.params = [record];
        if (this.resources.bufferOf(froxels, 'params') === undefined) return;
        // Na GPU já neste quadro (o envio dos froxels é do quadro seguinte): a entrada do kernel.
        const bytes = FroxelsSchema.pack(record);
        this.resources.writeNow(froxels, 'params', bytes);
        // O uniforme dos shaders só antes do primeiro registro do kernel: uma última fatia mínima e a grade fora de uso.
        if (this.target !== undefined && this.target !== this.seeded) {
            this.seeded = this.target;
            this.resources.writeNow(
                froxels,
                'frameParams',
                FroxelsSchema.pack({
                    ...record,
                    depth: [FROXEL_NEAR, FROXEL_NEAR * 4, Math.log(4), 0],
                }),
            );
        }
    }
}
