import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { AnyBufferSpec, Frame } from '../../scene/contracts/gpu';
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
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { Camera } from '../scene/Camera';
import { Light } from '../scene/Light';
import { Sky } from '../scene/sky/Sky';
import { splitPosition } from '../../scene/descriptors/blockPosition';
import { FogVolume } from './FogVolume';
import { Froxels } from './Froxels';
import { FROXEL_NEAR, FroxelsSchema } from './schemas';
import { froxelFrame, froxelFrameSlot, froxelReachSlot } from './shaders';

/** Slots do estágio dos dados da névoa. */
export interface FroxelFrameSlots extends SlotMap {
    /** Os froxels da cena (inseridos pelos estágios padrão). */
    readonly froxels: SingletonSlot<false>;
    /** Os volumes de névoa. */
    readonly fogs: EntitiesSlot;
    /** A câmera ativa (a grade é dela). */
    readonly camera: SingletonSlot<true>;
    /** As matrizes das câmeras (o slot da ativa). */
    readonly cameras: PoolSlot<true>;
    /** O céu: com a tabela da perspectiva aérea escrita, a atmosfera entra na grade como meio (spec 041, R21). */
    readonly sky: SingletonSlot<true>;
    /** A série do registro do quadro (spec 042): o kernel escreve a fatia do quadro e lê a do anterior. */
    readonly froxelFrame: ChannelSlot<false>;
    /** O alcance da câmera (spec 041, R21), escrito no fim do quadro anterior: a última fatia sai dele. */
    readonly froxelReach: ChannelSlot<false>;
}

const slots: FroxelFrameSlots = {
    froxels: slot.singleton(Froxels.schema, {
        access: 'readWrite',
        descriptors: ['frameParams', 'media'],
    }),
    fogs: slot.entities({ all: [FogVolume] }),
    camera: slot.singleton(Camera.schema, { optional: true }),
    cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
    sky: slot.singleton(Sky.schema, { optional: true }),
    ...froxelReachSlot,
    ...froxelFrameSlot,
};

type Ctx = TransitionContext<FroxelFrameSlots>;

/** O kernel dos parâmetros do quadro e os bytes do registro. */
const FRAME: PipelineDescriptor = {
    id: 'froxel_frame',
    role: 'compute',
    shader: froxelFrame,
    entryPoints: ['froxel_frame_main'],
};
const FRAME_BYTES = FroxelsSchema.stride;
/** vec4f de um registro de volume no buffer dos meios. */
const RECORD_VEC4 = 8;

/** Cópia de uma grade de densidade para o buffer dos meios (no início do quadro). */
interface GridCopy {
    readonly buffer: AnyBufferSpec;
    readonly bytes: number;
    readonly offset: number;
}

/**
 * FroxelFrameFlow — os dados da névoa do quadro (spec 033, R12; spec 042), antes de quem os lê: as sondas da luz
 * rebatida, as cáusticas, a luz das nuvens e a grade dos froxels (`FroxelFlow`). A cada quadro: as grades de densidade
 * copiadas para o buffer dos meios (`Froxels.media`) e os parâmetros do quadro montados na GPU
 * (`media_froxel_frame.wgsl`: a última fatia pela câmera ativa, a sequência das amostras, o tempo e a validade do
 * histórico), copiados para o uniforme que os shaders leem (`Froxels.frameParams`). Os registros dos volumes e o que
 * vem da cena nos parâmetros só são refeitos quando um evento marca o estágio; as funções de densidade da cena são
 * publicadas nos `Froxels` (a composição é de quem as usa). Com os dados prontos antes, ninguém lê os do quadro
 * anterior (a névoa dependia das sondas e as sondas da névoa: o estágio único ficava depois delas).
 */
export class FroxelFrameFlow extends Flow<FroxelFrameSlots, 'idle'> {
    readonly type = 'FroxelFrameFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.resource(FogVolume, 'grid'),
        use.descriptor(Froxels.schema, 'params'),
        // A validade da fatia anterior do histórico (o carimbo do canal), que a grade escreve depois neste quadro.
        use.descriptor(Froxels.schema, 'history', { lag: 1 }),
    ];
    readonly slots = slots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private prepared = false;
    private functionModules: readonly WgslModule[] = [];
    private mediaWritten = '';
    private mediaBuffer: AnyBufferSpec | undefined;
    private grids: GridCopy[] = [];
    /**
     * A cena da névoa espera ser refeita (os volumes, as funções de densidade, o que vem da cena nos parâmetros): só os
     * eventos a marcam — e a validade das séries mudada, vista por comparação; o que ainda não está pronto a mantém
     * marcada.
     */
    private sceneDirty = true;
    /** O que foi escrito nos parâmetros: o texto do registro e a validade das séries. */
    private written = '';
    private writtenHistory = false;
    private writtenReach = false;
    /** O uniforme dos shaders e o que já recebeu o que vem da cena (antes do primeiro registro do kernel). */
    private target: AnyBufferSpec | undefined;
    private seeded: AnyBufferSpec | undefined;
    /** Os pools dos registros das funções de densidade. */
    private readonly functionPools = new Set<string>();
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];
    private active = false;

    constructor(ctx: FlowContext) {
        super();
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
                        const froxels = c.bound.slots.froxels.resource as Froxels;
                        if (
                            this.historyValid(froxels) !== this.writtenHistory
                            || (c.bound.slots.froxelReach.age(1) === 1) !== this.writtenReach
                        )
                            this.sceneDirty = true;
                        if (this.sceneDirty) this.prepare(c);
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

    /** As grades no buffer dos meios e os parâmetros do quadro no uniforme. */
    dispatch(frame: Frame, bound: BoundFlow<FroxelFrameSlots>): void {
        if (!this.active) return;
        const params = bound.pipelines.get(FRAME.id);
        const record = bound.slots.froxelFrame.buffer(0);
        const target = this.target;
        if (
            params?.role !== 'compute'
            || !params.ready
            || record === undefined
            || target === undefined
            || this.mediaBuffer === undefined
        )
            return;
        for (const g of this.grids) frame.copy(g.buffer, this.mediaBuffer, g.bytes, 0, g.offset);
        // Os parâmetros do quadro (a última fatia pela câmera, a sequência, o tempo, a validade do histórico) e a cópia
        // deles para o uniforme que os shaders leem.
        frame.compute('FroxelFrameFlow.frame', (pass) => {
            pass.bind.setPipeline(params.spec);
            params.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
        });
        frame.copy(record, target, FRAME_BYTES);
        bound.slots.froxelFrame.written();
    }

    /** Solta as escutas. */
    override dispose(): void {
        for (const off of this.offs) off();
        super.dispose();
    }

    /** A fatia anterior do histórico dos froxels foi escrita no quadro anterior (o carimbo do canal). */
    private historyValid(froxels: Froxels): boolean {
        return this.resources.channelOf(froxels, 'history')?.age(1) === 1;
    }

    /** Os dados da névoa, quando um evento marca o estágio. */
    private prepare(c: Ctx): void {
        this.sceneDirty = false;
        const froxels = c.bound.slots.froxels.resource as Froxels;
        const fogs = c.bound.slots.fogs.entries;
        // A câmera ativa é do uniform dela (`active_camera`): o estágio só vê se há uma.
        const hasCamera = c.bound.slots.camera !== undefined;
        const sky = c.bound.slots.sky?.resource as Sky | undefined;
        // A atmosfera como meio (R21): com a tabela da câmera ativa escrita (o `SkyAerialFlow`, depois da grade nesta fase).
        const medium = sky !== undefined && sky.aerial && hasCamera;
        this.active = (fogs.length > 0 || medium) && hasCamera;
        // O alcance sob demanda: o kernel dos parâmetros lê a fatia anterior dele.
        if (fogs.length > 0 || medium) this.resources.ensureAllocated(froxels, 'reach');
        froxels.setActive(fogs.length > 0);
        froxels.setMedium(medium);
        sky?.setNear(medium);
        this.target = this.resources.bufferOf(froxels, 'frameParams');
        this.writeParams(
            c,
            froxels,
            fogs.length,
            medium && sky !== undefined ? sky.mediumRange : 0,
        );
        if (fogs.length === 0 && !medium) return;
        if (!this.prepared) {
            c.prepare(FRAME);
            this.prepared = true;
        }
        this.syncFunctions(
            froxels,
            fogs.map((e) => e.get(FogVolume)),
        );
        this.writeMedia(froxels, fogs);
        if (this.mediaBuffer === undefined) this.sceneDirty = true;
    }

    /** As funções de densidade dos volumes (uma por código), publicadas nos `Froxels` quando o conjunto muda. */
    private syncFunctions(froxels: Froxels, fogs: readonly FogVolume[]): void {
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
            modules.length === this.functionModules.length
            && modules.every((m, k) => m === this.functionModules[k]);
        if (same) return;
        this.functionModules = modules;
        froxels.setDensityFunctions(list);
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
            f.set([d.extinction, d.anisotropy, d.incandescence, 0], b + 12);
            f.set([d.albedo[0]!, d.albedo[1]!, d.albedo[2]!, 1], b + 16);
            f.set([d.emission[0]!, d.emission[1]!, d.emission[2]!, 0], b + 20);
            // As palavras por célula da grade (a densidade, ou densidade, temperatura e cor; spec 047, T048).
            u.set([d.gridSize[0]!, d.gridSize[1]!, d.gridSize[2]!, d.gridWords], b + 24);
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
        const history = this.historyValid(froxels);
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
