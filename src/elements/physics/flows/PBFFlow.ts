import { fluidExitSchema, particleLifeSchema } from '../../particles/ParticleLife';
import { bodySleepSlots } from '../sleep/shaders';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import type { World } from '../../../scene/world/World';
import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import type { AnyBufferSpec, ComputePass, Frame } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import type {
    BindingSource,
    BoundFlow,
    PreparedCompute,
    TransitionContext,
} from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type BodiesSlot,
    type PoolSlot,
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
    type ChannelSlot,
} from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { Time } from '../../../scene/time/Time';
import { NEIGHBOR_SEARCH_BASE_PARTICLES, SpatialHashGrid } from '../../gpu/compute/SpatialHashGrid';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../collision/CollisionScene';
import { GravityField } from '../forcefields/GravityField';
import { ParticlePhysics } from '../ParticlePhysics';
import { ParticleRegion } from '../ParticleRegion';
import { PBFSimParamsSchema, WET_PINNING_VECS } from '../schemas/simParams';
import { ParticleWallsSchema } from '../schemas/particleWalls';
import { PARTICLE_REBASE, ParticleRebase } from './ParticleRebase';
import { ParticleWalls } from './ParticleWalls';
import { MaterialTable } from '../material/MaterialTable';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { FluidMaterialRowSchema } from '../material/schemas';
import { fluidMaterialRows } from '../material/shaders';
import { SurfacePhysics } from '../wetting/SurfacePhysics';
import {
    pbfApply,
    pbfBoundary,
    pbfCollision,
    pbfExit,
    pbfDensityLambda,
    pbfPositionCorrect,
    pbfPredict,
    pbfVelocityUpdate,
    pbfVorticity,
    pbfXsph,
    pbfResources,
} from '../shaders/pbf';
import { FLUID_BOUNDARY_POLY6 } from '../../gpu/shaders/math';
import { PBFSchema } from '../bodies/schemas/PBFSchema';
import { PBFBoundarySchema, PBFDeltaSchema, PBFNormalSchema } from '../bodies/schemas/fluidWork';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import type { SubstepSolver } from '../../../scene/flows/Substeps';
import { PARTICLE_SUBSTEPS } from './particleSubsteps';

/** Expoente n do `s_corr`. */
const PBF_S_CORR_N = 4;
/** ε do confinamento de vorticidade (0 = desligado). */
const PBF_VORTICITY_EPS = 0;
/** Relaxação ε do denominador de λ (Macklin & Müller 2013), nas unidades de |∇C|² (1/m²). */
const PBF_RELAXATION = 600;
/** Coeficiente do `s_corr` para espaçamento de 0,05 m; escala com s² (mesma unidade de λ). */
const PBF_S_CORR_K_AT_5CM = 1e-4;

/** Opções do `PBFFlow`. */
export interface PBFFlowOptions {
    /**
     * Mínimo de substeps por passo de física (padrão 1); o passo estável do `ParticlePhysics` pode exigir mais (spec
     * 017). O passo vem do `Time` da cena.
     */
    readonly substeps?: number;
    /** Iterações de projeção de densidade por substep (padrão 4). */
    readonly solverIters?: number;
    /** Vizinhos guardados por partícula (padrão 64). */
    readonly maxNeighbors?: number;
}

/** Slots do PBF. */
export interface PBFSlots extends SlotMap {
    /** O estado do sono dos corpos (spec 045, T047): o canal `BodySleep`, lido com um quadro de atraso. */
    readonly sleep: ChannelSlot<false>;
    /** Pool de corpos do `bodyType` do registro. */
    readonly bodies: BodiesSlot;
    /** Relógio da cena (passos fixos do quadro). */
    readonly time: SingletonSlot<false>;
    /** Campo de gravidade (opcional; padrão `[0, −9,81, 0]`). */
    readonly gravity: SingletonSlot<true>;
    /** Comportamento das partículas (opcional; padrões do solver). */
    readonly physics: SingletonSlot<true>;
    readonly region: SingletonSlot<true>;
    /** Pools de colliders e de corpos rígidos (cada um presente ou não). */
    readonly colliderPools: PoolsSlot;
    /** O pool dos corpos rígidos donos de colliders (a pose e a velocidade que o solver rígido deixa no quadro). */
    readonly bodyPools: PoolsSlot;
    /** Entidades com collider (donos dos registros nos pools de collider). */
    readonly collision: SingletonSlot<false>;
    /** Correções Δp/Δv por partícula (pool do corpo, mesmo slot), separadas das posições lidas pelos vizinhos. */
    readonly delta: PoolSlot<false>;
    /** (nᵢ, ρᵢ) por partícula para a tensão superficial de Akinci (pool do corpo, mesmo slot; spec 030). */
    readonly normals: PoolSlot<false>;
    /** Fronteira sólida por partícula (pool do corpo, mesmo slot; Σ −B' n, Σ B; spec 034). */
    readonly boundary: PoolSlot<false>;
    /** A vida de cada partícula (spec 047, T004; o pool paralelo `ParticleLife`). */
    readonly life: PoolSlot<false>;
    /** As saídas do domínio aberto (spec 047, C33; o pool paralelo `FluidExit`). */
    readonly exits: PoolSlot<false>;
    /** O espaço de trabalho do solver: parâmetros por iteração, vizinhança, colliders (spec 039). */
    readonly work: WorkSlot<PBFWork>;
}

/** Resource de trabalho do `PBFFlow` (spec 039). */
class PBFWork extends FlowWork {
    static readonly schema = new StructSchema('PBFWork', {});
}

type Ctx = TransitionContext<PBFSlots>;

/**
 * PBFFlow — fluidos por Position Based Fluids. O quadro executa `time.steps × substeps` iterações; cada uma
 * reconstrói a vizinhança e roda predict → (densidade/λ → correção → aplicação → colisão)×N → velocidade →
 * vorticidade → XSPH com a sua região de `PBFSimParams` (`dt = stepDt / substeps`, `dt_frame = stepDt`) ligada por
 * offset dinâmico.
 *
 * O espaço de trabalho — parâmetros por iteração, busca de vizinhança (recriada quando a grade da física muda) —
 * é do Resource de trabalho (`PBFWork`); os dados derivados dos colliders vêm da cena de colisão (`CollisionScene`,
 * slot `collision`, spec 046); as correções, as normais e a fronteira por partícula são pools
 * do próprio corpo (spec 039). Tudo é preparado e religado em transições, nunca no `dispatch`.
 */
export class PBFFlow extends Flow<PBFSlots, 'running'> implements SubstepSolver {
    readonly type = 'PBFFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        // A reação nos corpos rígidos (P7): cada solver soma a sua parte; o `RigidReactionFlow` aplica e zera.
        use.pool(RigidReactionSchema.name, { access: 'accumulate' }),
        // As paredes da região posta pela GPU (spec 050, P4).
        use.descriptor(ParticleRegion.schema, 'walls', { after: ['WaterCouplingFlow'] }),
    ];
    readonly slots: PBFSlots;
    override readonly pipelines: readonly PipelineDescriptor[];
    protected readonly initialState = 'running' as const;
    protected readonly transitions: FlowTransitions<'running', TransitionContext<PBFSlots>>;

    private readonly work: WorkContext;
    private readonly minSubsteps: number;
    /** Substeps do quadro corrente (pelo passo estável da física). */
    private substeps = 1;
    private readonly solverIters: number;
    private readonly maxNeighbors: number;
    private readonly params: PerStepUniforms;
    /** Materiais já avisados de coesão/adesão grampeadas. */
    private readonly warnedClamp = new WeakSet<ParticlePhysics>();
    private neighborSearch: SpatialHashGrid;
    /** Grade com que a vizinhança foi criada. */
    private neighborKey: string;
    /** Geração da busca de vizinhança (discriminador próprio a cada recriação). */
    private neighborGeneration = 0;
    /** Iterações do quadro corrente (decididas em `framePrepare`). */
    private iterations = 0;
    /**
     * A vizinhança e os parâmetros das iterações esperam ser refeitos: só um evento os marca (os slots, os colliders, a
     * física, a gravidade ou a física de uma superfície enviadas, um recurso que entra ou sai) — e o que o motor não
     * avisa, visto por comparação (a contagem do pool, o passo e o teto de passos do relógio).
     */
    private paramsDirty = true;
    private seenCount = -1;
    /** A revisão da cena de colisão já vista. */
    private seenCollision = -1;
    private seenStepDt = -1;
    private seenSteps = -1;
    private readonly offs: readonly (() => void)[];

    private readonly world: World;
    /** As grandezas de cada material mecânico no domínio do solver (spec 045). */
    private readonly materials: MaterialTable;
    /** A mudança das partículas para a âncora do domínio (a fase comum, spec 045). */
    private readonly rebase: ParticleRebase;
    /** As paredes do domínio no trabalho do estágio (spec 050, P4): os programas leem estas ou as da região da cena. */
    private readonly walls: ParticleWalls;
    /** As paredes da região da cena (a fonte da cópia de cada quadro), ou `undefined` sem região. */
    private regionWalls: AnyBufferSpec | undefined;

    constructor(ctx: FlowContext, options: PBFFlowOptions = {}) {
        super();
        this.world = ctx.world;
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (
                    r instanceof GravityField
                    || r instanceof ParticlePhysics
                    || r instanceof SurfacePhysics
                    || r instanceof MechanicalMaterial
                )
                    this.paramsDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.paramsDirty = true;
            }),
        ];
        const work = new PBFWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            ...bodySleepSlots,
            // A torneira (spec 047, T027) escreve as partículas antes do passo.
            bodies: slot.bodies({
                access: 'readWrite',
                after: ['FluidSourceFlow', 'WaterCouplingFlow'],
            }),
            time: slot.singleton(Time.schema),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            physics: slot.singleton(ParticlePhysics.schema, { optional: true }),
            // A região posta pela GPU (spec 050, P4): com ela, as paredes vêm do descritor `walls` dela.
            region: slot.singleton(ParticleRegion.schema, { optional: true }),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS], { access: 'read' }),
            // Os corpos donos como o solver rígido os deixa; a reação (P7) é aplicada depois, pelo `RigidReactionFlow`.
            bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
            collision: slot.singleton(CollisionScene.schema),
            delta: slot.pool(PBFDeltaSchema.name),
            normals: slot.pool(PBFNormalSchema.name),
            boundary: slot.pool(PBFBoundarySchema.name),
            // A vida de cada partícula (spec 047, T004).
            life: slot.pool(particleLifeSchema(PBFSchema).name, {
                access: 'readWrite',
                after: ['FluidSourceFlow', 'WaterCouplingFlow'],
            }),
            exits: slot.pool(fluidExitSchema(PBFSchema).name, { access: 'readWrite' }),
            work: slot.work(() => work),
        };
        this.minSubsteps = Math.max(1, options.substeps ?? 1);
        this.solverIters = Math.max(1, options.solverIters ?? 4);
        this.maxNeighbors = options.maxNeighbors ?? 64;
        this.params = new PerStepUniforms(this.work, {
            id: 'pbf_params',
            schema: PBFSimParamsSchema,
        });
        this.params.reserve(1);
        this.rebase = new ParticleRebase(this.work, PBFSchema);
        this.walls = new ParticleWalls(this.work);
        this.materials = new MaterialTable(this.work, {
            discriminator: 'pbf_materials',
            schema: FluidMaterialRowSchema,
        });
        const grid = gridOf(ParticlePhysics.defaults);
        this.neighborKey = gridKeyOf(grid, NEIGHBOR_SEARCH_BASE_PARTICLES);
        this.neighborSearch = this.createNeighborSearch(grid, NEIGHBOR_SEARCH_BASE_PARTICLES);
        const compute = (
            id: string,
            shader: PipelineDescriptor['shader'],
            entry: string,
        ): PipelineDescriptor => ({
            id,
            role: 'compute',
            shader,
            entryPoints: [entry],
        });
        this.pipelines = [
            PARTICLE_REBASE,
            compute('pbf_predict', pbfPredict, 'pbf_predict_main'),
            {
                ...compute('pbf_boundary', pbfBoundary, 'pbf_boundary_main'),
                constants: FLUID_BOUNDARY_POLY6,
            },
            compute('pbf_density_lambda', pbfDensityLambda, 'pbf_density_lambda_main'),
            compute('pbf_position_correct', pbfPositionCorrect, 'pbf_position_correct_main'),
            compute('pbf_apply_position', pbfApply, 'pbf_apply_position_main'),
            compute('pbf_exit', pbfExit, 'pbf_exit_main'),
            compute('pbf_collision', pbfCollision, 'pbf_collision_main'),
            compute('pbf_velocity_update', pbfVelocityUpdate, 'pbf_velocity_update_main'),
            compute('pbf_vorticity', pbfVorticity, 'pbf_vorticity_main'),
            compute('pbf_xsph', pbfXsph, 'pbf_xsph_main'),
            compute('pbf_apply_velocity', pbfApply, 'pbf_apply_velocity_main'),
        ];
        const colliders = {
            to: 'running' as const,
            run: () => {
                this.paramsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                // O trabalho já está na cena: a vizinhança (fonte privada) liga ao que a C2 alocou.
                slotsResolved: {
                    to: 'running',
                    run: (_e, c) => {
                        c.bind(this.neighborSources());
                        this.paramsDirty = true;
                        this.neighborSearch.watchOverflow(c);
                    },
                },
                // O contador de estouro da vizinhança (spec 046, R15).
                timerElapsed: { run: (_e, c) => this.neighborSearch.readOverflow(c) },
                readDelivered: { run: (e, c) => void this.neighborSearch.overflowDelivered(e, c) },
                slotChanged: colliders,
                poolReallocated: colliders,
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'running',
                    run: (_e, c) => {
                        this.syncColliders(c);
                        // Nada por quadro: a vizinhança e os parâmetros só com um evento, ou com outra contagem, outro
                        // passo ou outro teto de passos; por quadro, só as iterações a gravar.
                        const time = c.bound.slots.time.resource as Time;
                        if (
                            c.bound.slots.bodies.count !== this.seenCount
                            || time.stepDt !== this.seenStepDt
                            || time.stepLimit !== this.seenSteps
                        )
                            this.paramsDirty = true;
                        this.prepareFrame(c);
                        this.iterations = time.steps * this.substeps;
                    },
                },
            },
        };
    }

    /** O grupo dos solvers de partículas que avançam juntos, subpasso a subpasso (spec 045, T051b). */
    readonly substepGroup = PARTICLE_SUBSTEPS;

    /** Grava as iterações do quadro (decididas em `framePrepare`), em sequência; fora do grupo. */
    dispatch(frame: Frame, bound: BoundFlow<PBFSlots>): void {
        const iterations = this.substepCount(bound);
        if (iterations === 0) return;
        this.recordBegin(frame, bound);
        for (let i = 0; i < iterations; i++) this.recordSubstep(frame, bound, i);
    }

    /** Os subpassos do quadro (0 sem partículas ou sem passo). */
    substepCount(bound: BoundFlow): number {
        const slots = (bound as BoundFlow<PBFSlots>).slots;
        if (slots.bodies.count === 0) return 0;
        // A região posta pela GPU sem partículas, e nenhum outro corpo no pool: nada a simular (spec 050, FR-027).
        const region = slots.region?.resource as ParticleRegion | undefined;
        if (region !== undefined && !region.awake && slots.bodies.count <= region.particles)
            return 0;
        return this.iterations;
    }

    /** Antes dos subpassos: as partículas de outro bloco passam à âncora do domínio (spec 044). */
    recordBegin(frame: Frame, bound: BoundFlow): void {
        const b = bound as BoundFlow<PBFSlots>;
        // As paredes da região (spec 050, P4), como a GPU as deixou, para o uniforme que os programas leem.
        const own = this.walls.buffer;
        if (this.regionWalls !== undefined && own !== undefined)
            frame.copy(this.regionWalls, own, ParticleWallsSchema.stride);
        const rebase = b.compute(PARTICLE_REBASE.id);
        frame.compute('PBFFlow.rebase', (pass) => {
            pass.marker('PBFFlow.rebase');
            pass.bind.setPipeline(rebase.spec);
            rebase.bindTo(pass.bind);
            pass.dispatch.invocations(b.slots.bodies.count, WORKGROUP_SIZE.value);
        });
    }

    /**
     * O subpasso `i`, inteiro no passe da busca de vizinhos (a vizinhança acompanha cada subpasso; dentro do passe, cada
     * despacho vê o que o anterior escreveu — cada passe aberto custa mais que um despacho destas partículas).
     */
    recordSubstep(frame: Frame, bound: BoundFlow, i: number): void {
        const b = bound as BoundFlow<PBFSlots>;
        const count = b.slots.bodies.count;
        const p = (id: string): PreparedCompute => b.compute(id);
        const predict = p('pbf_predict');
        const boundary = p('pbf_boundary');
        const densityLambda = p('pbf_density_lambda');
        const positionCorrect = p('pbf_position_correct');
        const applyPosition = p('pbf_apply_position');
        const exit = p('pbf_exit');
        const collision = p('pbf_collision');
        const velocityUpdate = p('pbf_velocity_update');
        const vorticity = p('pbf_vorticity');
        const xsph = p('pbf_xsph');
        const applyVelocity = p('pbf_apply_velocity');
        const offset = [this.params.offset(i)];
        const run = (pass: ComputePass, k: PreparedCompute, label: string): void => {
            pass.marker(label);
            pass.bind.setPipeline(k.spec);
            k.bindTo(pass.bind, { draw: offset });
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        };
        this.neighborSearch.record(frame, count, (pass) => {
            run(pass, predict, 'PBFFlow.predict');
            // Colisão dentro do laço do solver: cada projeção de densidade é seguida da projeção nos colliders.
            for (let it = 0; it < this.solverIters; it++) {
                run(pass, boundary, 'PBFFlow.boundary');
                run(pass, densityLambda, 'PBFFlow.density_lambda');
                run(pass, positionCorrect, 'PBFFlow.position_correct');
                run(pass, applyPosition, 'PBFFlow.apply_position');
                // A retirada no domínio aberto, com a saída gravada (spec 047, C33), antes da colisão.
                run(pass, exit, 'PBFFlow.exit');
                run(pass, collision, 'PBFFlow.collision');
            }
            run(pass, velocityUpdate, 'PBFFlow.velocity_update');
            run(pass, vorticity, 'PBFFlow.vorticity');
            run(pass, xsph, 'PBFFlow.xsph');
            run(pass, applyVelocity, 'PBFFlow.apply_velocity');
        });
    }

    /** Libera os kernels da busca de vizinhança (os buffers são do `PBFWork` e saem da cena com ele). */
    override dispose(): void {
        for (const off of this.offs) off();
        this.neighborSearch.dispose();
    }

    private createNeighborSearch(
        grid: ReturnType<ParticlePhysics['gridFor']>,
        capacity: number,
    ): SpatialHashGrid {
        const ns = new SpatialHashGrid(this.work, {
            // Uma geração por grade: a busca recriada (a física mudou) não pode repetir as specs da anterior — a C1
            // devolveria os bind groups antigos, ligados aos buffers destruídos.
            discriminator: `ns:pbf:gen${this.neighborGeneration++}`,
            label: 'NS',
            table: {
                maxParticles: capacity,
                particleStrideF32: PBFSchema.stride / 4,
                cellSize: grid.cellSize,
                gridDim: grid.gridDim,
                origin: grid.origin,
            },
            neighbors: { max: this.maxNeighbors, byRank: true },
        });
        return ns;
    }

    private neighborSources(): Map<WgslResource, BindingSource> {
        return new Map<WgslResource, BindingSource>([
            [fluidMaterialRows, this.materials.buffer],
            [pbfResources.neighborList, this.neighborSearch.neighborList],
            [pbfResources.neighborCount, this.neighborSearch.neighborCount],
            [pbfResources.neighborOrder, this.neighborSearch.neighborOrder],
        ]);
    }

    /** A cena de colisão mudou (a revisão dela): a tabela do ancoramento segue a ordem das superfícies dos colliders. */
    private syncColliders(ctx: Ctx): void {
        const scene = ctx.bound.slots.collision.resource as CollisionScene;
        if (scene.revision === this.seenCollision) return;
        this.seenCollision = scene.revision;
        this.paramsDirty = true;
    }

    /**
     * Antes da gravação: vizinhança pela grade da física (recriada e religada quando muda) e preparada para as
     * iterações do quadro, e uma região de `PBFSimParams` por iteração.
     */
    private prepareFrame(ctx: Ctx): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const bound = ctx.bound;
        const time = bound.slots.time.resource as Time;
        this.seenStepDt = time.stepDt;
        this.seenSteps = time.stepLimit;
        const physics =
            (bound.slots.physics?.resource as ParticlePhysics | undefined)
            ?? ParticlePhysics.defaults;
        // Os líquidos dos corpos (spec 045, T009): substeps pelo passo estável da física (spec 017: abaixo de 5 cm o
        // passo fixo explodia o fluido); coesão e adesão podem pedir mais (spec 030) — o passo serve ao mais forte, e a
        // de cada líquido é grampeada pelo teto comum. Com as duas em zero, é o passo estável do PBF.
        const liquids = this.materials
            .materialsOf(this.world, bound.slots.bodies)
            .map((m) => physics.liquidOf(m));
        const surface = physics.surfaceStepOf(
            time.stepDt,
            physics.pbfStableDt,
            Math.max(this.minSubsteps, physics.substeps),
            liquids,
        );
        if (surface.clamped) this.warnClamp(physics, surface.limit);
        this.substeps = surface.substeps;
        // O ancoramento da gota solta por superfície (T066d): a padrão e as da cena, na ordem do mapa dos colliders.
        const surfaces = [SurfacePhysics.defaults, ...CollisionScene.surfacePhysics(this.world)];
        // A tabela por corpo (spec 045): a massa da partícula, a densidade de repouso, a restituição, o peso do inverso
        // da massa e a superfície do líquido de cada corpo neste domínio.
        if (
            this.materials.rebuild(this.world, bound.slots.bodies, (m, slot, reference) =>
                physics.fluidRow(
                    m,
                    slot,
                    reference,
                    physics.liquidRow(
                        physics.liquidOf(m),
                        m.data.density,
                        surface.limit,
                        'PBF',
                        surfaces,
                        WET_PINNING_VECS,
                    ),
                ),
            )
        )
            ctx.bind(new Map([[fluidMaterialRows, this.materials.buffer]]));
        const grid = gridOf(physics);
        // A busca do tamanho do pool (dobrando a partir da base), até o que o adaptador comporta: refeita quando muda.
        const capacity = SpatialHashGrid.neighborCapacityFor(
            'PBFFlow',
            bound.slots.bodies.count,
            this.maxNeighbors,
            this.work.core.capabilities().limits.maxStorageBufferBindingSize,
            bound.slots.bodies,
        );
        const key = gridKeyOf(grid, capacity);
        if (key !== this.neighborKey) {
            this.neighborSearch.dispose();
            this.neighborSearch = this.createNeighborSearch(grid, capacity);
            this.neighborKey = key;
            ctx.bind(this.neighborSources());
        }
        // As regiões de todas as iterações que um quadro pode ter (o teto de passos do relógio).
        const iterations = this.seenSteps * this.substeps;
        this.neighborSearch.prepareParticles(
            bound.slots.bodies.buffer,
            bound.slots.bodies.live,
            iterations,
        );
        // Uma região por iteração (a C2 realoca e religa o fornecedor do trabalho quando cresce).
        this.params.reserve(iterations);
        const accel = (
            bound.slots.gravity?.resource as GravityField | undefined
        )?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        const count = bound.slots.bodies.count;
        this.seenCount = count;
        this.rebase.write(count, physics.anchor);
        // As paredes: as do `ParticlePhysics`; com uma região na cena, as dela, copiadas a cada quadro (`recordBegin`).
        const region = bound.slots.region?.resource as ParticleRegion | undefined;
        this.regionWalls =
            region === undefined ? undefined : this.work.resources.bufferOf(region, 'walls');
        if (region === undefined)
            this.walls.write(physics.domainMin, physics.domainMax, physics.openBounds);
        else if (this.regionWalls === undefined) this.paramsDirty = true;
        const spacingRatio = physics.particleSpacing / 0.05;
        for (let i = 0; i < iterations; i++) {
            this.params.write(i, {
                gravity: [accel[0] ?? 0, accel[1] ?? -9.81, accel[2] ?? 0],
                substeps: this.substeps,
                solver_iters: this.solverIters,
                dt: time.stepDt / this.substeps,
                h: physics.pbfSmoothingLength,
                relaxation: PBF_RELAXATION,
                s_corr_k: PBF_S_CORR_K_AT_5CM * spacingRatio * spacingRatio,
                s_corr_n: PBF_S_CORR_N,
                vorticity_eps: PBF_VORTICITY_EPS,
                xsph_c: physics.xsph,
                particle_count: count,
                max_neighbors: this.maxNeighbors,
                neighbor_stride: this.neighborSearch.particleCapacity,
                collision_radius: physics.particleSpacing / 2,
                // Mais de um material entre os corpos (spec 045): o laço dos vizinhos lê o de cada vizinho.
                mixed_materials: this.materials.mixed ? 1 : 0,
                // A âncora do domínio (spec 044): as posições, o domínio e a grade são locais a ela.
                anchor: [...physics.anchor, 0],
                bound_min: physics.domainMin,
                bound_max: physics.domainMax,
                open_bounds: physics.openBounds ? 1 : 0,
                mass_over_density: physics.particleMass / physics.restDensity,
                support: physics.pbfSmoothingLength,
                // A iteração da região: o kernel tira dela o fim do substep (o mesmo tempo em qualquer taxa, spec 009).
                iteration: i,
            });
        }
        this.params.flush(iterations);
    }

    /** Aviso único por `ParticlePhysics`: a coesão ou a adesão de um líquido acima do teto de substeps foi grampeada. */
    private warnClamp(physics: ParticlePhysics, limit: number): void {
        if (this.warnedClamp.has(physics)) return;
        this.warnedClamp.add(physics);
        console.warn(
            'PBFFlow: a coesão ou a adesão de um líquido exige mais que o teto de substeps; usando no máximo '
                + limit.toPrecision(3),
        );
    }
}

/** Vizinhança com raio = suporte do núcleo (h) e grade pelo domínio. */
function gridOf(physics: ParticlePhysics): ReturnType<ParticlePhysics['gridFor']> {
    return physics.gridFor(physics.pbfSmoothingLength);
}

function gridKeyOf(grid: ReturnType<ParticlePhysics['gridFor']>, capacity: number): string {
    return `${grid.cellSize}|${grid.gridDim.join(',')}|${grid.origin.join(',')}|${capacity}`;
}
