import type { Frame, StorageBufferSpec, UniformBufferSpec } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { World } from '../../../scene/world/World';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import type { BindingSource, TransitionContext } from '../../../scene/flows/FlowBinding';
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
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { Time } from '../../../scene/time/Time';
import { GpuWordSchema } from '../../gpu/compute/schemas';
import { hashTableSize } from '../../gpu/compute/SpatialHashGrid';
import { SoftBody } from '../bodies/SoftBody';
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
    ParticleContactVec4Schema,
    particleContact,
    particleContactResources as R,
} from './shaders';

/**
 * Os pools de partículas que entram no contato entre solvers, com o estágio que os avança. `soft`: o corpo mole guarda o
 * inverso da massa de cada partícula em `pos.w` e tem o raio de contato dele; os demais têm a massa e o espaçamento do
 * `ParticlePhysics` da cena. `grid`: o solver é de grade (MPM) e recebe a correção de posição como velocidade.
 */
const KINDS = [
    { id: 'sph', schema: SPHSchema, solver: 'SPHFlow', soft: false, grid: false },
    { id: 'pbf', schema: PBFSchema, solver: 'PBFFlow', soft: false, grid: false },
    { id: 'mpmFluid', schema: MPMFluidSchema, solver: 'MPMFlow', soft: false, grid: true },
    { id: 'mpmSoft', schema: MPMSoftSchema, solver: 'MPMFlow', soft: false, grid: true },
    { id: 'xpbd', schema: XPBDSoftSchema, solver: 'XPBDFlow', soft: true, grid: false },
    { id: 'fem', schema: FEMSchema, solver: 'FEMFlow', soft: true, grid: false },
] as const;

/** Rodadas do contato por quadro (juntar, pôr na grade, resolver, devolver): uma só deixa o contato mole. */
const ROUNDS = 4;

type KindId = (typeof KINDS)[number]['id'];

/** Slots do estágio do contato entre solvers. */
/** Cada pool de partículas, depois do solver dele (presente ou não). */
type PoolSlots = Readonly<Record<KindId, PoolSlot<true>>>;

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
export class ParticleContactFlow extends Flow<ParticleContactSlots, 'idle'> {
    readonly type = 'ParticleContactFlow';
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
    private insert: string | null = null;
    private clear: string | null = null;
    /** Baldes da grade. */
    private table = 0;
    private total = 0;
    /** Refazer a lista: só um evento marca (os slots, as contagens, um pool realocado). */
    private dirty = true;
    /** Passos de física no quadro (0: os solvers não rodaram). */
    private steps = 0;
    /** As partículas de cada pool na última vez em que a lista foi refeita. */
    private seen: Partial<Record<KindId, number | undefined>> = {};

    constructor(ctx: FlowContext) {
        super();
        this.world = ctx.world;
        this.resources = ctx.resources;
        const work = new ParticleContactWork();
        this.workContext = { core: ctx.core, resources: ctx.resources, work };
        work.use({ descriptors: () => this.descriptors() });
        const pools = Object.fromEntries(
            KINDS.map((k) => [
                k.id,
                slot.pool(k.schema.name, {
                    optional: true,
                    access: 'readWrite',
                    after: [k.solver],
                }),
            ]),
        ) as Record<KindId, PoolSlot<true>>;
        this.slots = { ...pools, time: slot.singleton(Time.schema), work: slot.work(() => work) };
        const mark = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: mark,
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
                        )
                            this.dirty = true;
                        this.prepare(c);
                    },
                },
            },
        };
    }

    dispatch(frame: Frame): void {
        const solve = this.solve;
        const insert = this.insert;
        const clear = this.clear;
        if (this.steps === 0 || solve === null || insert === null || clear === null) return;
        const pipelines = this.workContext.work.pipelines;
        const active = this.active;
        const total = this.total;
        const table = this.table;
        frame.compute('ParticleContactFlow', (pass) => {
            for (let round = 0; round < ROUNDS; round++) {
                pipelines.use(pass.bind, clear);
                pass.dispatch.invocations(table, WORKGROUP_SIZE.value);
                for (const kind of active) {
                    pipelines.use(pass.bind, kind.gather);
                    pass.dispatch.invocations(kind.count, WORKGROUP_SIZE.value);
                }
                pipelines.use(pass.bind, insert);
                pass.dispatch.invocations(total, WORKGROUP_SIZE.value);
                pipelines.use(pass.bind, solve);
                pass.dispatch.invocations(total, WORKGROUP_SIZE.value);
                for (const kind of active) {
                    pipelines.use(pass.bind, kind.scatter);
                    pass.dispatch.invocations(kind.count, WORKGROUP_SIZE.value);
                }
            }
        });
    }

    private descriptors(): GPUDescriptor[] {
        const list = (id: string, perParticle: number): GPUDescriptor => ({
            id,
            role: 'storage-rw',
            schema: ParticleContactVec4Schema,
            upload: 'never',
            count: this.capacity * perParticle,
        });
        const words = (id: string, count: number): GPUDescriptor => ({
            id,
            role: 'storage-rw',
            schema: GpuWordSchema,
            upload: 'never',
            count,
        });
        return [
            list('contact_proxies', 1),
            list('contact_state', 1),
            list('contact_deltas', 2),
            // A grade: os baldes (o dobro das partículas, potência de dois) e a lista encadeada.
            words('contact_heads', hashTableSize(this.capacity)),
            words('contact_next', this.capacity),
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
        if (this.solve !== null) work.pipelines.release(this.solve);
        if (this.insert !== null) work.pipelines.release(this.insert);
        if (this.clear !== null) work.pipelines.release(this.clear);
        this.active = [];
        this.solve = null;
        this.insert = null;
        this.clear = null;
        const pools = c.bound.slots;
        this.seen = {
            sph: pools.sph?.count,
            pbf: pools.pbf?.count,
            mpmFluid: pools.mpmFluid?.count,
            mpmSoft: pools.mpmSoft?.count,
            xpbd: pools.xpbd?.count,
            fem: pools.fem?.count,
        };
        const present = KINDS.flatMap((k) => {
            const pool = c.bound.slots[k.id];
            return pool === undefined || pool.count === 0 ? [] : [{ k, pool }];
        });
        if (present.length < 2) return;
        const total = present.reduce((n, p) => n + p.pool.count, 0);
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
                    stride: k.schema.stride / 4,
                    vel: k.schema.offsetOf('vel') / 4,
                    count: pool.count,
                    base,
                    radius,
                    inv_mass: k.soft ? -1 : 1 / physics.particleMass,
                    // O corpo mole guarda o raio de contato de cada partícula em `pred.w` (`SoftBody`).
                    radius_at: k.soft ? k.schema.offsetOf('pred') / 4 + 3 : NONE.value,
                    by_velocity: k.grid ? 1 : 0,
                }),
            );
            base += pool.count;
        });
        this.resources.writeNow(
            work,
            'contact_ranges',
            ParticleContactRangesSchema.pack({
                base: [bases.slice(0, 4), bases.slice(4, 8)],
                total,
                table_mask: hashTableSize(this.capacity) - 1,
                // A célula do dobro do maior raio: o par em contato está na célula da partícula ou numa vizinha.
                cell_size: 2 * largest,
                rounds: ROUNDS,
            }),
        );
        const proxies = this.own<StorageBufferSpec>('contact_proxies');
        const lists: [WgslResource, BindingSource][] = [
            [R.proxies, proxies],
            [R.state, this.own<StorageBufferSpec>('contact_state')],
            [R.deltas, this.own<StorageBufferSpec>('contact_deltas')],
        ];
        this.active = present.map(({ k, pool }) => {
            const own: [WgslResource, BindingSource][] = [
                [R.pool, pool.buffer],
                [R.live, pool.live],
                [R.kind, this.own<UniformBufferSpec>(kindParams(k.id))],
                [R.ranges, this.own<UniformBufferSpec>('contact_ranges')],
                ...lists,
            ];
            const kernel = (entry: string): string =>
                work.pipelines.kernel({
                    discriminator: `contact:${entry}:${k.id}`,
                    shader: particleContact,
                    entryPoint: `particle_contact_${entry}_main`,
                    bindings: new Map(own),
                });
            return { gather: kernel('gather'), scatter: kernel('scatter'), count: pool.count };
        });
        const heads = this.own<StorageBufferSpec>('contact_heads');
        const grid: [WgslResource, BindingSource][] = [
            ...lists,
            [R.ranges, this.own<UniformBufferSpec>('contact_ranges')],
            [R.heads, heads],
            [R.next, this.own<StorageBufferSpec>('contact_next')],
        ];
        this.insert = work.pipelines.kernel({
            discriminator: 'contact:insert',
            shader: particleContact,
            entryPoint: 'particle_contact_insert_main',
            bindings: new Map(grid),
        });
        this.solve = work.pipelines.kernel({
            discriminator: 'contact:solve',
            shader: particleContact,
            entryPoint: 'particle_contact_solve_main',
            bindings: new Map(grid),
        });
        this.clear = work.pipelines.kernel({
            discriminator: 'contact:clear',
            shader: particleContact,
            entryPoint: 'particle_contact_clear_main',
            bindings: new Map(grid),
        });
        this.table = hashTableSize(this.capacity);
        this.total = total;
    }
}
