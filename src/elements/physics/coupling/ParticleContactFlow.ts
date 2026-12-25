import type { Frame, StorageBufferSpec, UniformBufferSpec } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { World } from '../../../scene/world/World';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import {
    slot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { Time } from '../../../scene/time/Time';
import { SpatialHashGrid, hashTableSize } from '../../gpu/compute/SpatialHashGrid';
import { ParticleBody } from '../bodies/ParticleBody';
import { MaterialTable } from '../material/MaterialTable';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { FluidMaterialRowSchema, MechanicalMaterialSchema } from '../material/schemas';
import { BodyRecordSchema } from '../bodies/schemas/BodyRecordSchema';
import { fluidMaterialRows } from '../material/shaders';
import { SoftBody } from '../bodies/SoftBody';
import { CharacterController } from '../queries/CharacterController';
import { FEMFaceSchema, XPBDFaceSchema } from '../bodies/schemas/SoftFaceSchema';
import {
    FEMSchema,
    MPMFluidSchema,
    MPMSoftSchema,
    PBFSchema,
    SPHSchema,
    XPBDSoftSchema,
} from '../bodies/schemas';
import { ParticlePhysics } from '../ParticlePhysics';
import {
    PARTICLE_CONTACT_KINDS,
    ParticleContactKindSchema,
    ParticleContactRangesSchema,
    ParticleContactRoundSchema,
    ParticleContactVec4Schema,
    particleContact,
    particleContactPoolFor,
    particleContactFacesFor,
    ParticleContactFacesSchema,
    particleContactResources as R,
} from './shaders';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { MAX_SUBSTEP_SLOTS, type SubstepCoupler } from '../../../scene/flows/Substeps';
import { PARTICLE_SUBSTEPS } from '../flows/particleSubsteps';

/**
 * Os pools de partículas que entram no contato entre solvers, com o estágio que os avança. `soft`: o corpo mole guarda o
 * inverso da massa de cada partícula em `pos.w` e tem o raio de contato dele; os demais têm a massa e o espaçamento do
 * `ParticlePhysics` da cena. `grid`: o solver é de grade (MPM) e recebe a correção de posição como velocidade.
 */
const KINDS = [
    { id: 'sph', schema: SPHSchema, solver: 'SPHFlow', soft: false, grid: false, pressure: 'sph' },
    { id: 'pbf', schema: PBFSchema, solver: 'PBFFlow', soft: false, grid: false, pressure: 'pbf' },
    {
        id: 'mpmFluid',
        schema: MPMFluidSchema,
        solver: 'MPMFlow',
        soft: false,
        grid: true,
        pressure: 'mpm',
    },
    {
        id: 'mpmSoft',
        schema: MPMSoftSchema,
        solver: 'MPMFlow',
        soft: false,
        grid: true,
        pressure: 'none',
    },
    {
        id: 'xpbd',
        schema: XPBDSoftSchema,
        solver: 'XPBDFlow',
        soft: true,
        grid: false,
        pressure: 'none',
    },
    { id: 'fem', schema: FEMSchema, solver: 'FEMFlow', soft: true, grid: false, pressure: 'none' },
] as const;

/**
 * As faces dos corpos moles no contato (C11): o pool dos triângulos de cada solver de posição e o pool das partículas
 * deles. A partícula de outro pool sai do triângulo, não só das esferas dos nós.
 */
const FACE_KINDS = [
    { id: 'xpbdFaces', schema: XPBDFaceSchema, nodes: 'xpbd' },
    { id: 'femFaces', schema: FEMFaceSchema, nodes: 'fem' },
] as const;

type FaceKindId = (typeof FACE_KINDS)[number]['id'];

const faceParams = (id: FaceKindId): string => `contact_faces:${id}`;

/**
 * Rodadas do contato por quadro (juntar, pôr na grade, resolver, devolver) quando ele roda depois dos solvers, fora do
 * grupo de subpassos: uma só deixa o contato mole. No grupo (spec 045, T051b) é uma rodada por rodada dos solvers.
 */
const ROUNDS = 4 as const;

/** A região da rodada fora do grupo (as de 1 a `MAX_SUBSTEP_SLOTS` rodadas intercaladas vêm antes dela). */
const SEQUENTIAL_ROUND = MAX_SUBSTEP_SLOTS;

type KindId = (typeof KINDS)[number]['id'];

/** Slots do estágio do contato entre solvers. */
/** Cada pool de partículas, depois do solver dele (presente ou não). */
type PoolSlots = Readonly<
    Record<
        | KindId
        | FaceKindId
        | 'characterInputs'
        | 'characterStates'
        | 'bodyRecords'
        | 'bodyMaterials',
        PoolSlot<true>
    >
>;

export type ParticleContactSlots = SlotMap
    & PoolSlots & {
        /** O tempo da cena (os passos do quadro). */
        readonly time: SingletonSlot<false>;
        /** A lista comum, as correções, a grade e os parâmetros de cada pool. */
        readonly work: WorkSlot<ParticleContactWork>;
    };

/** O Resource de trabalho do contato entre solvers. */
export class ParticleContactWork extends FlowWork {
    /** Sem dado próprio: só os descritores das partes. */
    static readonly schema = new StructSchema('ParticleContactWork', {});
}

type Ctx = TransitionContext<ParticleContactSlots>;

/** Um pool no contato deste quadro: os kernels de juntar e de devolver e quantas partículas. */
interface ActiveKind {
    readonly gather: string;
    readonly scatter: string;
    readonly count: number;
}

const kindParams = (id: KindId): string => `contact_kind:${id}`;

/**
 * ParticleContactFlow — o contato entre partículas de solvers diferentes (P7). Cada solver de partículas avança as suas
 * sozinho; este estágio, depois deles na fase `physics`, junta as partículas de todos os pools presentes numa lista comum,
 * monta uma grade sobre ela e resolve os pares de pools diferentes que se sobrepõem: cada partícula
 * sai da sobreposição e perde a velocidade de aproximação na proporção do inverso da massa dela. O fluido enche o pano e
 * o empurra, o corpo elástico boia ou afunda, dois fluidos de solvers diferentes não se atravessam. Com menos de dois
 * pools com partículas na cena, nada roda. A lista, a grade e os parâmetros são do Resource de trabalho, refeitos só
 * quando um evento marca (os pools, as contagens).
 */
export class ParticleContactFlow
    extends Flow<ParticleContactSlots, 'idle'>
    implements SubstepCoupler
{
    readonly type = 'ParticleContactFlow';
    /** O grupo dos solvers de partículas: uma rodada depois de cada rodada dos subpassos deles (spec 045, T051b). */
    readonly substepGroup = PARTICLE_SUBSTEPS;
    readonly slots: ParticleContactSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly world: World;
    private readonly resources: ResourceDirectory;
    private readonly workContext: WorkContext;
    /** Partículas que a lista comum comporta. */
    private capacity = 64;
    /** Os pools no contato (menos de dois: o estágio não roda). */
    private active: ActiveKind[] = [];
    private solve: string | null = null;
    /** A grade de pontos sobre a lista comum, com a ordem fixa dentro do balde (spec 046, R5). */
    private readonly grid: SpatialHashGrid;
    /** A massa das partículas de fluido pelo material do corpo de cada uma (spec 045). */
    private readonly materials: MaterialTable;
    /** As regiões da rodada (uma por número de rodadas intercaladas, e a das rodadas fora do grupo). */
    private readonly roundParams: PerStepUniforms;
    /**
     * Os offsets da região de cada número de rodadas intercaladas (índice = rodadas); o índice 0, o das rodadas fora do
     * grupo. Calculados quando a lista é refeita, não por quadro.
     */
    private roundOffsets: readonly number[][] = [];
    private readonly offs: readonly (() => void)[];
    private total = 0;
    /** Refazer a lista: só um evento marca (os slots, as contagens, um pool realocado). */
    private dirty = true;
    /** Passos de física no quadro (0: os solvers não rodaram). */
    private steps = 0;
    /** As partículas de cada pool na última vez em que a lista foi refeita. */
    private seen: Partial<Record<KindId | FaceKindId | 'characterStates', number | undefined>> = {};
    /** As faces no contato deste quadro: o kernel do passe delas e quantas. */
    private faceKinds: { readonly gather: string; readonly count: number }[] = [];

    constructor(ctx: FlowContext) {
        super();
        this.world = ctx.world;
        this.resources = ctx.resources;
        const work = new ParticleContactWork();
        this.workContext = { core: ctx.core, resources: ctx.resources, work };
        work.use({ descriptors: () => this.descriptors() });
        this.materials = new MaterialTable(this.workContext, {
            discriminator: 'contact_materials',
            schema: FluidMaterialRowSchema,
        });
        this.roundParams = new PerStepUniforms(this.workContext, {
            id: 'contact_round',
            schema: ParticleContactRoundSchema,
        });
        this.roundParams.reserve(SEQUENTIAL_ROUND + 1);
        for (let k = 1; k <= MAX_SUBSTEP_SLOTS; k++)
            this.roundParams.write(k - 1, { slots: k, interleaved: 1 });
        this.roundParams.write(SEQUENTIAL_ROUND, { slots: ROUNDS, interleaved: 0 });
        this.grid = new SpatialHashGrid(this.workContext, {
            discriminator: 'contact_grid',
            label: 'ParticleContactFlow.grid',
            sort: true,
        });
        const pools = Object.fromEntries(
            KINDS.map((k) => [
                k.id,
                slot.pool(k.schema.name, {
                    optional: true,
                    access: 'readWrite',
                    // A torneira (spec 047, T027) faz nascer antes, no mesmo passo.
                    after: [k.solver, 'FluidSourceFlow', 'WaterCouplingFlow'],
                }),
            ]),
        ) as Record<KindId, PoolSlot<true>>;
        // Os personagens (C16): as cápsulas de que as partículas saem, na posição do quadro.
        const characters = {
            characterInputs: slot.pool(CharacterController.inputSchema.name, {
                optional: true,
                access: 'read',
            }),
            characterStates: slot.pool(CharacterController.stateSchema.name, {
                optional: true,
                access: 'read',
                after: ['SpatialQueryFlow'],
            }),
        };
        // Os registros dos corpos e os materiais (C21): a permeância do pano, pelo material do corpo de cada nó.
        const bodyTables = {
            bodyRecords: slot.pool(BodyRecordSchema.name, { optional: true, access: 'read' }),
            bodyMaterials: slot.pool(MechanicalMaterialSchema.name, {
                optional: true,
                access: 'read',
            }),
        };
        // Os triângulos dos corpos moles (C11): lidos, escritos só na inserção.
        const facePools = Object.fromEntries(
            FACE_KINDS.map((k) => [
                k.id,
                slot.pool(k.schema.name, { optional: true, access: 'read' }),
            ]),
        ) as Record<FaceKindId, PoolSlot<true>>;
        this.slots = {
            ...pools,
            ...facePools,
            ...characters,
            ...bodyTables,
            time: slot.singleton(Time.schema),
            work: slot.work(() => work),
        };
        const mark = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
            },
        };
        // Um corpo ou um material que entra, sai ou muda: a tabela por corpo é refeita (spec 045).
        const concerns = (r: unknown): boolean =>
            r instanceof ParticleBody
            || r instanceof MechanicalMaterial
            || r instanceof ParticlePhysics;
        this.offs = [
            ctx.events.on('resourcesChanged', (e) => {
                if (e.added.some(concerns) || e.removed.some(concerns)) this.dirty = true;
            }),
            ctx.events.on('resourceReady', (e) => {
                if (concerns(e.payload.resource)) this.dirty = true;
            }),
        ];
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.dirty = true;
                        this.grid.watchOverflow(c);
                    },
                },
                // O contador de estouro da grade (spec 046, R15).
                timerElapsed: { run: (_e, c) => this.grid.readOverflow(c) },
                readDelivered: { run: (e, c) => void this.grid.overflowDelivered(e, c) },
                slotChanged: mark,
                slotLost: mark,
                poolReallocated: mark,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.steps = (c.bound.slots.time.resource as Time).data.steps;
                        // O que o motor não avisa, visto por comparação: um pool que ganhou ou perdeu partículas.
                        const pools = c.bound.slots;
                        const seen = this.seen;
                        if (
                            pools.sph?.count !== seen.sph
                            || pools.pbf?.count !== seen.pbf
                            || pools.mpmFluid?.count !== seen.mpmFluid
                            || pools.mpmSoft?.count !== seen.mpmSoft
                            || pools.xpbd?.count !== seen.xpbd
                            || pools.fem?.count !== seen.fem
                            || pools.xpbdFaces?.count !== seen.xpbdFaces
                            || pools.femFaces?.count !== seen.femFaces
                            || pools.characterStates?.count !== seen.characterStates
                        )
                            this.dirty = true;
                        this.prepare(c);
                    },
                },
            },
        };
    }

    /** Fora do grupo de subpassos: as rodadas do quadro (`ROUNDS`) depois dos solvers, cada uma com a sua grade. */
    dispatch(frame: Frame): void {
        const solve = this.solve;
        if (this.steps === 0 || solve === null) return;
        const offsets = this.roundOffsets[0]!;
        this.round(frame, solve, offsets);
        this.round(frame, solve, offsets);
        this.round(frame, solve, offsets);
        this.round(frame, solve, offsets);
    }

    /** No grupo de subpassos: uma rodada das `slots` do quadro, depois da rodada dos solvers. */
    recordCoupling(frame: Frame, _bound: BoundFlow, slots: number): void {
        const solve = this.solve;
        if (this.steps === 0 || solve === null) return;
        this.round(frame, solve, this.roundOffsets[slots]!);
    }

    /** Uma rodada: juntar os pools na lista comum, montar a grade sobre ela e, no último passe dela, resolver e devolver. */
    private round(frame: Frame, solve: string, round: number[]): void {
        const pipelines = this.workContext.work.pipelines;
        const active = this.active;
        const total = this.total;
        frame.compute('ParticleContactFlow.gather', (pass) => {
            for (const kind of active) {
                pipelines.use(pass.bind, kind.gather);
                pass.dispatch.invocations(kind.count, WORKGROUP_SIZE.value);
            }
        });
        this.grid.record(frame, undefined, (pass) => {
            pipelines.use(pass.bind, solve, { draw: round });
            pass.dispatch.invocations(total, WORKGROUP_SIZE.value);
            // As faces dos corpos moles (C11), sobre a mesma grade, antes da devolução.
            for (const face of this.faceKinds) {
                pipelines.use(pass.bind, face.gather, { draw: round });
                pass.dispatch.invocations(face.count, WORKGROUP_SIZE.value);
            }
            for (const kind of active) {
                pipelines.use(pass.bind, kind.scatter, { draw: round });
                pass.dispatch.invocations(kind.count, WORKGROUP_SIZE.value);
            }
        });
    }

    override dispose(): void {
        for (const off of this.offs) off();
        this.grid.destroy();
    }

    private descriptors(): GPUDescriptor[] {
        const list = (id: string, perParticle: number): GPUDescriptor => ({
            id,
            role: 'storage-rw',
            schema: ParticleContactVec4Schema,
            upload: 'never',
            count: this.capacity * perParticle,
        });
        return [
            list('contact_proxies', 1),
            list('contact_state', 1),
            list('contact_deltas', 2),
            list('contact_pressure', 1),
            list('contact_face_delta', 3),
            {
                // O lugar dos pools dos personagens quando não há nenhum (C16): um registro do maior dos dois esquemas.
                id: 'contact_no_characters',
                role: 'storage-rw',
                schema: ParticleContactVec4Schema,
                upload: 'never',
                count:
                    Math.max(
                        CharacterController.inputSchema.stride,
                        CharacterController.stateSchema.stride,
                    ) / 16,
            },
            ...FACE_KINDS.map(
                (k): GPUDescriptor => ({
                    id: faceParams(k.id),
                    role: 'uniform',
                    schema: ParticleContactFacesSchema,
                    upload: 'never',
                }),
            ),
            {
                id: 'contact_ranges',
                role: 'uniform',
                schema: ParticleContactRangesSchema,
                upload: 'never',
            },
            ...KINDS.map(
                (k): GPUDescriptor => ({
                    id: kindParams(k.id),
                    role: 'uniform',
                    schema: ParticleContactKindSchema,
                    upload: 'never',
                }),
            ),
        ];
    }

    private own<T>(id: string): T {
        return this.resources.bufferOf(this.workContext.work, id) as T;
    }

    /** Quando um evento marca: os pools presentes, o lugar de cada um na lista comum, os parâmetros, a grade e os kernels. */
    private prepare(c: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        const work = this.workContext.work;
        for (const kind of this.active) {
            work.pipelines.release(kind.gather);
            work.pipelines.release(kind.scatter);
        }
        for (const face of this.faceKinds) work.pipelines.release(face.gather);
        this.faceKinds = [];
        if (this.solve !== null) work.pipelines.release(this.solve);
        this.active = [];
        this.solve = null;
        const pools = c.bound.slots;
        this.seen = {
            sph: pools.sph?.count,
            pbf: pools.pbf?.count,
            mpmFluid: pools.mpmFluid?.count,
            mpmSoft: pools.mpmSoft?.count,
            xpbd: pools.xpbd?.count,
            fem: pools.fem?.count,
            xpbdFaces: pools.xpbdFaces?.count,
            femFaces: pools.femFaces?.count,
            characterStates: pools.characterStates?.count,
        };
        const present = KINDS.flatMap((k) => {
            const pool = c.bound.slots[k.id];
            return pool === undefined || pool.count === 0 ? [] : [{ k, pool }];
        });
        // Os personagens (C16): com eles, um pool só já tem com quem colidir.
        const inputs = c.bound.slots.characterInputs;
        const states = c.bound.slots.characterStates;
        const characters =
            inputs !== undefined && states !== undefined ? Math.min(inputs.count, states.count) : 0;
        if (present.length < (characters > 0 ? 1 : 2)) return;
        const total = present.reduce((n, p) => n + p.pool.count, 0);
        // As faces dos corpos moles presentes (C11).
        const faces = FACE_KINDS.flatMap((f) => {
            const pool = c.bound.slots[f.id];
            const order = present.findIndex((p) => p.k.id === f.nodes);
            return pool === undefined || pool.count === 0 || order < 0 ? [] : [{ f, pool, order }];
        });
        if (total > this.capacity) {
            this.capacity = 2 ** Math.ceil(Math.log2(total));
            work.refresh();
        }
        const physics = ParticlePhysics.of(this.world);
        const fluidRadius = physics.data.particleSpacing / 2;
        // Os inícios dos pools que não entram ficam no fim da lista: nenhuma partícula é deles.
        const bases = new Array<number>(PARTICLE_CONTACT_KINDS).fill(total);
        let base = 0;
        let largest = 0;
        present.forEach(({ k, pool }, order) => {
            bases[order] = base;
            const radius = k.soft ? SoftBody.CONTACT_RADIUS : fluidRadius;
            // O corpo de tetraedros pode ter nós de raio maior que o padrão: a célula cobre até o dobro dele.
            largest = Math.max(largest, k.soft ? 2 * radius : radius);
            this.resources.writeNow(
                work,
                kindParams(k.id),
                ParticleContactKindSchema.pack({
                    count: pool.count,
                    base,
                    radius,
                    by_velocity: k.grid ? 1 : 0,
                }),
            );
            base += pool.count;
        });
        const cell = Math.max(2 * largest, 4 * fluidRadius);
        this.resources.writeNow(
            work,
            'contact_ranges',
            ParticleContactRangesSchema.pack({
                base: [bases.slice(0, 4), bases.slice(4, 8)],
                total,
                // A tabela da grade de pontos para a lista comum (`SpatialHashGrid.prepare`).
                table_mask: hashTableSize(total) - 1,
                // A célula do dobro do maior raio, e ao menos o suporte do núcleo da pressão (C10): o par em contato e o
                // par ao alcance do núcleo estão na célula da partícula ou numa vizinha.
                cell_size: cell,
                // O comprimento do núcleo da pressão: o espaçamento das partículas de fluido (o suporte, dois).
                pressure_h: 2 * fluidRadius,
                characters,
                anchor: [...physics.anchor, 0],
            }),
        );
        // A massa das partículas de fluido pelo material do corpo de cada uma (spec 045): a tabela por corpo dos pools
        // que não guardam a massa na partícula (os registros dos corpos são um pool só para todos).
        this.materials.rebuild(
            this.world,
            present.filter((p) => !p.k.soft).map((p) => p.pool),
            (m, slot, reference) => physics.fluidRow(m, slot, reference),
        );
        // As regiões da rodada (escritas uma vez; enviadas com o trabalho) e os offsets de cada uma.
        this.roundParams.flush(SEQUENTIAL_ROUND + 1);
        this.roundOffsets = Array.from({ length: MAX_SUBSTEP_SLOTS + 1 }, (_, k) => [
            this.roundParams.offset(k === 0 ? SEQUENTIAL_ROUND : k - 1),
        ]);
        const proxies = this.own<StorageBufferSpec>('contact_proxies');
        const lists: [WgslResource, BindingSource][] = [
            [R.proxies, proxies],
            [R.state, this.own<StorageBufferSpec>('contact_state')],
            [R.deltas, this.own<StorageBufferSpec>('contact_deltas')],
            [R.pressure, this.own<StorageBufferSpec>('contact_pressure')],
            [R.faceDelta, this.own<StorageBufferSpec>('contact_face_delta')],
        ];
        this.active = present.map(({ k, pool }) => {
            // O pool pelo registro gerado do esquema dele; o corpo mole guarda o inverso da massa e o raio de cada
            // partícula, os demais os tiram do material do corpo e do pool.
            const { shader, pool: poolResource } = particleContactPoolFor({
                schema: k.schema,
                soft: k.soft,
                pressure: k.pressure,
            });
            // O corpo mole lê o material do corpo de cada nó (a permeância, C21): os registros e os materiais vêm dos
            // pools da cena, pelo fornecedor deles.
            const own: [WgslResource, BindingSource][] = [
                [poolResource, pool.buffer],
                [R.live, pool.live],
                [R.kind, this.own<UniformBufferSpec>(kindParams(k.id))],
                [R.ranges, this.own<UniformBufferSpec>('contact_ranges')],
                [fluidMaterialRows, this.materials.buffer],
                [R.round, this.roundParams.source()],
                ...lists,
            ];
            const kernel = (entry: string): string =>
                work.pipelines.kernel({
                    discriminator: `contact:${entry}:${k.id}`,
                    shader,
                    entryPoint: `particle_contact_${entry}_main`,
                    bindings: new Map(own),
                });
            return { gather: kernel('gather'), scatter: kernel('scatter'), count: pool.count };
        });
        // A grade sobre a lista comum, uma reconstrução por rodada: até uma reconstrução por rodada intercalada (o teto do grupo de subpassos).
        this.grid.prepare(proxies, total, cell, MAX_SUBSTEP_SLOTS);
        // O passe das faces dos corpos moles (C11), ligado à grade já preparada.
        this.faceKinds = faces.map(({ f, pool, order }) => {
            const params = this.own<UniformBufferSpec>(faceParams(f.id));
            this.resources.writeNow(
                work,
                faceParams(f.id),
                ParticleContactFacesSchema.pack({
                    count: pool.count,
                    nodes: bases[order]!,
                    kind: order,
                }),
            );
            const { shader, pool: faceResource } = particleContactFacesFor(f.schema);
            const gather = work.pipelines.kernel({
                discriminator: `contact:faces:${f.id}`,
                shader,
                entryPoint: 'particle_contact_faces_main',
                bindings: new Map<WgslResource, BindingSource>([
                    [faceResource, pool.buffer],
                    [R.faces, params],
                    [R.ranges, this.own<UniformBufferSpec>('contact_ranges')],
                    [R.round, this.roundParams.source()],
                    [R.proxies, proxies],
                    [R.state, this.own<StorageBufferSpec>('contact_state')],
                    [R.pressure, this.own<StorageBufferSpec>('contact_pressure')],
                    [R.cellStart, this.grid.cellStart],
                    [R.cellCount, this.grid.cellCount],
                    [R.cellItems, this.grid.cellItems],
                    [R.faceDelta, this.own<StorageBufferSpec>('contact_face_delta')],
                ]),
            });
            return { gather, count: pool.count };
        });
        this.solve = work.pipelines.kernel({
            discriminator: 'contact:solve',
            shader: particleContact,
            entryPoint: 'particle_contact_solve_main',
            bindings: new Map<WgslResource, BindingSource>([
                ...lists,
                [R.ranges, this.own<UniformBufferSpec>('contact_ranges')],
                [R.round, this.roundParams.source()],
                [R.cellStart, this.grid.cellStart],
                [R.cellCount, this.grid.cellCount],
                [R.cellItems, this.grid.cellItems],
                // Sem personagens, um buffer vazio próprio (o laço não passa da contagem zero).
                [
                    R.characterInputs,
                    inputs?.buffer ?? this.own<StorageBufferSpec>('contact_no_characters'),
                ],
                [
                    R.characterStates,
                    states?.buffer ?? this.own<StorageBufferSpec>('contact_no_characters'),
                ],
                [
                    R.characterLive,
                    inputs?.live ?? this.own<StorageBufferSpec>('contact_no_characters'),
                ],
            ]),
        });
        this.total = total;
    }
}
