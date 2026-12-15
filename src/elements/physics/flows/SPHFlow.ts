import { fluidExitSchema, particleLifeSchema } from '../../particles/ParticleLife';
import { bodySleepSlots } from '../sleep/shaders';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import type { World } from '../../../scene/world/World';
import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import type { ComputePass, Frame } from '../../../scene/contracts/gpu';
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
import { ParticlePhysics, TAIT_GAMMA } from '../ParticlePhysics';
import { SPHSchema } from '../bodies/schemas/SPHSchema';
import { SPHBoundarySchema, SPHNormalSchema } from '../bodies/schemas/fluidWork';
import { SPHSimParamsSchema, WET_PINNING_VECS } from '../schemas/simParams';
import { PARTICLE_REBASE, ParticleRebase } from './ParticleRebase';
import { MaterialTable } from '../material/MaterialTable';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { FluidMaterialRowSchema } from '../material/schemas';
import { fluidMaterialRows } from '../material/shaders';
import { SurfacePhysics } from '../wetting/SurfacePhysics';
import {
    sphBoundary,
    sphCollision,
    sphExit,
    sphDensity,
    sphForces,
    sphIntegrate,
    sphNormals,
    sphPressure,
    sphResources,
} from '../shaders/sph';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import type { SubstepSolver } from '../../../scene/flows/Substeps';
import { PARTICLE_SUBSTEPS } from './particleSubsteps';

/** Opções do `SPHFlow`. */
export interface SPHFlowOptions {
    /** Mínimo de substeps por passo (padrão 1); o passo estável do `ParticlePhysics` pode exigir mais. */
    readonly substeps?: number;
    /** Vizinhos guardados por partícula (padrão 128; o suporte 2h tem ~73 vizinhos em repouso). */
    readonly maxNeighbors?: number;
}

/** Slots do SPH. */
export interface SPHSlots extends SlotMap {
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
    /** Pools de colliders e de corpos rígidos (cada um presente ou não). */
    readonly colliderPools: PoolsSlot;
    /** O pool dos corpos rígidos donos de colliders (a pose e a velocidade que o solver rígido deixa no quadro). */
    readonly bodyPools: PoolsSlot;
    /** Entidades com collider (donos dos registros nos pools de collider). */
    readonly collision: SingletonSlot<false>;
    /** Normais de superfície por partícula (pool do corpo, mesmo slot; tensão superficial de Akinci, spec 030). */
    readonly normals: PoolSlot<false>;
    /** Fronteira sólida por partícula (pool do corpo, mesmo slot; Σ −B' n, Σ B; Akinci et al. 2012). */
    readonly boundary: PoolSlot<false>;
    /** A vida de cada partícula (spec 047, T004; o pool paralelo `ParticleLife`). */
    readonly life: PoolSlot<false>;
    /** As saídas do domínio aberto (spec 047, C33; o pool paralelo `FluidExit`). */
    readonly exits: PoolSlot<false>;
    /** O espaço de trabalho do solver: parâmetros por iteração, vizinhança, colliders (spec 039). */
    readonly work: WorkSlot<SPHWork>;
}

/** Resource de trabalho do `SPHFlow` (spec 039). */
class SPHWork extends FlowWork {
    static readonly schema = new StructSchema('SPHWork', {});
}

type Ctx = TransitionContext<SPHSlots>;

/**
 * SPHFlow — fluidos por Smoothed Particle Hydrodynamics fracamente compressível (Tait). O quadro executa
 * `time.steps × substeps` iterações, com `substeps` pelo passo estável do `ParticlePhysics` (CFL 0,4 h/c); cada
 * uma reconstrói a vizinhança (raio = suporte 2h) e roda densidade → pressão → forças → integração → colisão com a
 * sua região de `SPHSimParams` (`dt = stepDt / substeps`, `dt_frame = stepDt`) ligada por offset dinâmico. Massa,
 * suavização, rigidez, viscosidade, restituição e domínio vêm da física.
 *
 * O espaço de trabalho — parâmetros por iteração, busca de vizinhança (recriada quando a grade da física muda) —
 * é do Resource de trabalho (`SPHWork`); os dados derivados dos colliders vêm da cena de colisão (`CollisionScene`,
 * slot `collision`, spec 046); as normais e a fronteira por partícula são pools do próprio
 * corpo (spec 039). Tudo é preparado e religado em transições (`framePrepare`, entidades e pools de collider), nunca no
 * `dispatch`.
 */
export class SPHFlow extends Flow<SPHSlots, 'running'> implements SubstepSolver {
    readonly type = 'SPHFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        // A reação nos corpos rígidos (P7): cada solver soma a sua parte; o `RigidReactionFlow` aplica e zera.
        use.pool(RigidReactionSchema.name, { access: 'readWrite', scope: 'entities' }),
    ];
    readonly slots: SPHSlots;
    override readonly pipelines: readonly PipelineDescriptor[];
    protected readonly initialState = 'running' as const;
    protected readonly transitions: FlowTransitions<'running', TransitionContext<SPHSlots>>;

    private readonly work: WorkContext;
    private readonly minSubsteps: number;
    private readonly maxNeighbors: number;
    private readonly params: PerStepUniforms;
    /** Coesão > 0 no quadro corrente: grava o passe de normais (decidido em `framePrepare`). */
    private cohesionOn = false;
    /** Materiais já avisados de coesão/adesão grampeadas. */
    private readonly warnedClamp = new WeakSet<ParticlePhysics>();
    private neighborSearch: SpatialHashGrid;
    /** Grade com que a vizinhança foi criada. */
    private neighborKey: string;
    /** Geração da busca de vizinhança (discriminador próprio a cada recriação). */
    private neighborGeneration = 0;
    /** Iterações do quadro corrente (decididas em `framePrepare`). */
    private iterations = 0;
    private substeps = 1;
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

    constructor(ctx: FlowContext, options: SPHFlowOptions = {}) {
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
        const work = new SPHWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            ...bodySleepSlots,
            // A torneira (spec 047, T027) escreve as partículas antes do passo.
            bodies: slot.bodies({ access: 'readWrite', after: ['FluidSourceFlow'] }),
            time: slot.singleton(Time.schema),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            physics: slot.singleton(ParticlePhysics.schema, { optional: true }),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS], { access: 'read' }),
            // Os corpos donos como o solver rígido os deixa; a reação (P7) é aplicada depois, pelo `RigidReactionFlow`.
            bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
            collision: slot.singleton(CollisionScene.schema),
            normals: slot.pool(SPHNormalSchema.name),
            boundary: slot.pool(SPHBoundarySchema.name),
            // A vida de cada partícula (spec 047, T004).
            life: slot.pool(particleLifeSchema(SPHSchema).name, {
                access: 'readWrite',
                after: ['FluidSourceFlow'],
            }),
            exits: slot.pool(fluidExitSchema(SPHSchema).name, { access: 'readWrite' }),
            work: slot.work(() => work),
        };
        this.minSubsteps = Math.max(1, options.substeps ?? 1);
        this.maxNeighbors = options.maxNeighbors ?? 128;
        this.params = new PerStepUniforms(this.work, {
            id: 'sph_params',
            schema: SPHSimParamsSchema,
        });
        this.params.reserve(1);
        this.rebase = new ParticleRebase(this.work, SPHSchema);
        this.materials = new MaterialTable(this.work, {
            discriminator: 'sph_materials',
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
            compute('sph_boundary', sphBoundary, 'sph_boundary_main'),
            compute('sph_density', sphDensity, 'sph_density_main'),
            compute('sph_normals', sphNormals, 'sph_normals_main'),
            compute('sph_pressure', sphPressure, 'sph_pressure_main'),
            compute('sph_forces', sphForces, 'sph_forces_main'),
            compute('sph_integrate', sphIntegrate, 'sph_integrate_main'),
            compute('sph_exit', sphExit, 'sph_exit_main'),
            compute('sph_collision', sphCollision, 'sph_collision_main'),
            compute('sph_wet_pinning', sphCollision, 'sph_wet_pinning_main'),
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
    dispatch(frame: Frame, bound: BoundFlow<SPHSlots>): void {
        const iterations = this.substepCount(bound);
        if (iterations === 0) return;
        this.recordBegin(frame, bound);
        for (let i = 0; i < iterations; i++) this.recordSubstep(frame, bound, i);
    }

    /** Os subpassos do quadro (0 sem partículas ou sem passo). */
    substepCount(bound: BoundFlow): number {
        return (bound as BoundFlow<SPHSlots>).slots.bodies.count === 0 ? 0 : this.iterations;
    }

    /** Antes dos subpassos: as partículas de outro bloco passam à âncora do domínio (spec 044). */
    recordBegin(frame: Frame, bound: BoundFlow): void {
        const b = bound as BoundFlow<SPHSlots>;
        const rebase = b.compute(PARTICLE_REBASE.id);
        frame.compute('SPHFlow.rebase', (pass) => {
            pass.marker('SPHFlow.rebase');
            pass.bind.setPipeline(rebase.spec);
            rebase.bindTo(pass.bind);
            pass.dispatch.invocations(b.slots.bodies.count, WORKGROUP_SIZE.value);
        });
    }

    /**
     * O subpasso `i`, inteiro no passe da busca de vizinhos: cada passe aberto custa mais que um despacho destas
     * partículas, e dentro do passe cada despacho vê o que o anterior escreveu.
     */
    recordSubstep(frame: Frame, bound: BoundFlow, i: number): void {
        const b = bound as BoundFlow<SPHSlots>;
        const count = b.slots.bodies.count;
        const boundary = b.compute('sph_boundary');
        const density = b.compute('sph_density');
        const normals = b.compute('sph_normals');
        const pressure = b.compute('sph_pressure');
        const forces = b.compute('sph_forces');
        const integrate = b.compute('sph_integrate');
        const exit = b.compute('sph_exit');
        const collision = b.compute('sph_collision');
        const wetPinning = b.compute('sph_wet_pinning');
        const offset = [this.params.offset(i)];
        const run = (pass: ComputePass, p: PreparedCompute, label: string): void => {
            pass.marker(label);
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind, { draw: offset });
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        };
        this.neighborSearch.record(frame, count, (pass) => {
            run(pass, boundary, 'SPHFlow.boundary');
            run(pass, density, 'SPHFlow.density');
            if (this.cohesionOn) run(pass, normals, 'SPHFlow.normals');
            run(pass, pressure, 'SPHFlow.pressure');
            run(pass, forces, 'SPHFlow.forces');
            run(pass, integrate, 'SPHFlow.integrate');
            // A retirada no domínio aberto, com a saída gravada (spec 047, C33), antes da colisão.
            run(pass, exit, 'SPHFlow.exit');
            run(pass, collision, 'SPHFlow.collision');
            run(pass, wetPinning, 'SPHFlow.wet_pinning');
        });
    }

    /** Libera os kernels da busca de vizinhança (os buffers são do `SPHWork` e saem da cena com ele). */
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
            discriminator: `ns:sph:gen${this.neighborGeneration++}`,
            label: 'NS',
            table: {
                maxParticles: capacity,
                particleStrideF32: SPHSchema.stride / 4,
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
            [sphResources.neighborList, this.neighborSearch.neighborList],
            [sphResources.neighborCount, this.neighborSearch.neighborCount],
            [sphResources.neighborOrder, this.neighborSearch.neighborOrder],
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
     * iterações do quadro, substeps pelo passo estável e uma região de `SPHSimParams` por iteração.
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
        // Os líquidos dos corpos (spec 045, T009): o passo serve ao mais forte; a coesão e a adesão de cada um, grampeadas
        // pelo teto comum.
        const liquids = this.materials
            .materialsOf(this.world, bound.slots.bodies)
            .map((m) => physics.liquidOf(m));
        const surface = physics.surfaceStepOf(
            time.stepDt,
            physics.sphStableDt,
            this.minSubsteps,
            liquids,
        );
        if (surface.clamped) this.warnClamp(physics, surface.limit);
        this.substeps = surface.substeps;
        this.cohesionOn = liquids.some((l) => Math.min(l.cohesion, surface.limit) > 0);
        // O ancoramento da gota solta por superfície (T066d): a padrão e as da cena, na ordem do mapa dos colliders.
        const surfaces = [SurfacePhysics.defaults, ...CollisionScene.surfacePhysics(this.world)];
        // A tabela por corpo (spec 045): a massa da partícula, a densidade de repouso, a rigidez, a viscosidade, a
        // restituição e a superfície do líquido de cada corpo neste domínio.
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
                        'SPH',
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
            'SPHFlow',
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
        for (let i = 0; i < iterations; i++) {
            this.params.write(i, {
                gravity: [accel[0] ?? 0, accel[1] ?? -9.81, accel[2] ?? 0],
                substeps: this.substeps,
                dt: time.stepDt / this.substeps,
                h: physics.sphSmoothingLength,
                gamma: TAIT_GAMMA,
                xsph_c: physics.xsph,
                collision_radius: physics.particleSpacing / 2,
                particle_count: count,
                max_neighbors: this.maxNeighbors,
                neighbor_stride: this.neighborSearch.particleCapacity,
                // Mais de um material entre os corpos (spec 045): o laço dos vizinhos lê o de cada vizinho.
                mixed_materials: this.materials.mixed ? 1 : 0,
                // A âncora do domínio (spec 044): as posições, o domínio e a grade são locais a ela.
                anchor: [...physics.anchor, 0],
                bound_min: physics.domainMin,
                bound_max: physics.domainMax,
                open_bounds: physics.openBounds ? 1 : 0,
                support: 2 * physics.sphSmoothingLength,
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
            'SPHFlow: a coesão ou a adesão de um líquido exige mais que o teto de substeps; usando no máximo '
                + limit.toPrecision(3),
        );
    }
}

/** Vizinhança com raio = suporte do núcleo (2h) e grade pelo domínio. */
function gridOf(physics: ParticlePhysics): ReturnType<ParticlePhysics['gridFor']> {
    return physics.gridFor(2 * physics.sphSmoothingLength);
}

function gridKeyOf(grid: ReturnType<ParticlePhysics['gridFor']>, capacity: number): string {
    return `${grid.cellSize}|${grid.gridDim.join(',')}|${grid.origin.join(',')}|${capacity}`;
}
