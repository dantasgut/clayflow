import { bodySleepSlots } from '../sleep/shaders';
import { fluidExitSchema, particleLifeSchema } from '../../particles/ParticleLife';
import { MPMFluidSchema } from '../bodies/schemas/MPMFluidSchema';
import { MPMSoftSchema } from '../bodies/schemas/MPMSoftSchema';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import type { Frame } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import type { BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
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
import { Time } from '../../../scene/time/Time';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../collision/CollisionScene';
import { GravityField } from '../forcefields/GravityField';
import { ParticlePhysics } from '../ParticlePhysics';
import { MPMSimParamsSchema } from '../schemas/simParams';
import type { World } from '../../../scene/world/World';
import { ParticleBody } from '../bodies/ParticleBody';
import { PARTICLE_REBASE, ParticleRebase } from './ParticleRebase';
import { MaterialTable } from '../material/MaterialTable';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { MPMMaterialRowSchema } from '../material/schemas';
import { mpmMaterialRows } from '../material/shaders';
import { MPMGridNodeSchema } from '../schemas/simState';
import {
    mpmClearGrid,
    mpmExit,
    mpmG2P,
    mpmGridUpdate,
    mpmP2G,
    mpmParticleCollision,
} from '../shaders/mpm';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import type { SubstepSolver } from '../../../scene/flows/Substeps';
import { PARTICLE_SUBSTEPS } from './particleSubsteps';

/** Escala do ponto fixo das somas atômicas da grade. */
/**
 * As unidades do ponto fixo da grade por partícula (spec 045, T084): a escala é `MPM_FIXED_UNITS / m`, com `m` a maior
 * massa de partícula dos materiais presentes — a mesma resolução de velocidade e a mesma folga (cerca de 200 m/s por nó
 * antes de transbordar o i32) em qualquer espaçamento e densidade. No domínio padrão (5 cm, 1000 kg/m³: 0,125 kg) dá
 * 1e7, a escala fixa de antes; com grãos de 5 mm a escala fixa deixava cada parcela com poucas unidades.
 */
const MPM_FIXED_UNITS = 1.25e6;
/** `material_id` do WGSL. */
const MPM_MATERIAL_ELASTIC = 0;
const MPM_MATERIAL_FLUID = 2;

/** Opções do `MPMFlow`. */
export interface MPMFlowOptions {
    /** Mínimo de substeps por passo (padrão 1); o passo estável do `ParticlePhysics` pode exigir mais. */
    readonly substeps?: number;
}

/** Slots do MPM. */
export interface MPMSlots extends SlotMap {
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
    /** A vida de cada partícula (spec 047, T004; o pool paralelo `ParticleLife`). */
    readonly life: PoolSlot<false>;
    /** As saídas do domínio aberto do MPM fluido (spec 047, C33); sem elas no sólido. */
    readonly exits?: PoolSlot<true>;
    /** O pool dos corpos rígidos donos de colliders (a pose e a velocidade que o solver rígido deixa no quadro). */
    readonly bodyPools: PoolsSlot;
    /** Entidades com collider (donos dos registros nos pools de collider). */
    readonly collision: SingletonSlot<false>;
    /** O espaço de trabalho do solver: a grade do domínio, os parâmetros por iteração, os colliders (spec 039). */
    readonly work: WorkSlot<MPMWork>;
}

/** Resource de trabalho do `MPMFlow` (spec 039). */
class MPMWork extends FlowWork {
    static readonly schema = new StructSchema('MPMWork', {});
}

type Ctx = TransitionContext<MPMSlots>;

/**
 * MPMFlow — corpos por Material Point Method (MLS-MPM: limpa grade → P2G → atualização da grade → G2P → colisão):
 * fluido fracamente compressível (`MPMFluidSchema`) ou sólido neo-Hookean (`MPMSoftSchema`), conforme o `bodyType` do
 * registro. O quadro executa `time.steps × substeps` iterações, com `substeps` pelo passo estável do
 * `ParticlePhysics`, cada uma com a sua região de `MPMSimParams` (`dt = stepDt / substeps`, `dt_frame = stepDt`)
 * ligada por offset dinâmico. Massa, volume, grade (célula 2s sobre o domínio), módulo volumétrico e Lamé vêm do
 * `ParticlePhysics`.
 *
 * Slots: pool de partículas, `Time`, `GravityField` e `ParticlePhysics` (opcionais), pools de collider e a cena de
 * colisão (`CollisionScene`, spec 046). O espaço de trabalho — grade e parâmetros por iteração — é do Resource de
 * trabalho (`MPMWork`, spec 039), redimensionado em transições (`framePrepare`), nunca no `dispatch`.
 */
export class MPMFlow extends Flow<MPMSlots, 'running'> implements SubstepSolver {
    readonly type = 'MPMFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        // A reação nos corpos rígidos (P7): cada solver soma a sua parte; o `RigidReactionFlow` aplica e zera.
        use.pool(RigidReactionSchema.name, { access: 'readWrite', scope: 'entities' }),
    ];
    readonly slots: MPMSlots;
    override readonly pipelines: readonly PipelineDescriptor[];
    protected readonly initialState = 'running' as const;
    protected readonly transitions: FlowTransitions<'running', TransitionContext<MPMSlots>>;

    private readonly work: WorkContext;
    private readonly bodyType: string;
    /** O corpo é fluido (o passe de retirada com as saídas, spec 047, C33). */
    private readonly fluid: boolean;
    private readonly minSubsteps: number;
    private readonly params: PerStepUniforms;
    private grid: ReturnType<ParticlePhysics['gridFor']>;
    private gridKey = '';
    /** Iterações do quadro corrente (decididas em `framePrepare`) e os substeps por passo dos parâmetros escritos. */
    private iterations = 0;
    private substeps = 1;
    /**
     * A grade e os parâmetros das iterações esperam ser refeitos: só um evento os marca (os slots, a física ou a
     * gravidade enviadas) — e o que o motor não avisa, visto por comparação (a contagem do pool, o passo e o teto de
     * passos do relógio).
     */
    private paramsDirty = true;
    private seenCount = -1;
    private seenStepDt = -1;
    private seenSteps = -1;
    private readonly stopListening: () => void;
    private readonly world: World;
    /** As grandezas do material de cada corpo no domínio do solver (spec 045). */
    private readonly materials: MaterialTable;
    /** A mudança das partículas para a âncora do domínio (a fase comum, spec 045). */
    private readonly rebase: ParticleRebase;

    constructor(ctx: FlowContext, options: MPMFlowOptions = {}) {
        super();
        const offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (
                    r instanceof GravityField
                    || r instanceof ParticlePhysics
                    || r instanceof MechanicalMaterial
                )
                    this.paramsDirty = true;
            }),
            // Um corpo ou um material que entra ou sai: a tabela por corpo é refeita (spec 045).
            ctx.events.on('resourcesChanged', (e) => {
                const concerns = (r: unknown): boolean =>
                    r instanceof ParticleBody || r instanceof MechanicalMaterial;
                if (e.added.some(concerns) || e.removed.some(concerns)) this.paramsDirty = true;
            }),
        ];
        this.stopListening = () => {
            for (const off of offs) off();
        };
        this.world = ctx.world;
        const work = new MPMWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            ...bodySleepSlots,
            // A torneira (spec 047, T027) escreve as partículas antes do passo.
            bodies: slot.bodies({ access: 'readWrite', after: ['FluidSourceFlow'] }),
            time: slot.singleton(Time.schema),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            physics: slot.singleton(ParticlePhysics.schema, { optional: true }),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS], { access: 'read' }),
            // A vida de cada partícula do pool do `bodyType` (spec 047, T004).
            life: slot.pool(
                particleLifeSchema(
                    ctx.bodyType === MPMSoftSchema.name ? MPMSoftSchema : MPMFluidSchema,
                ).name,
                { access: 'readWrite', after: ['FluidSourceFlow'] },
            ),
            // Só o fluido tem as saídas (o mesmo programa serve o sólido, sem elas).
            ...(ctx.bodyType === MPMSoftSchema.name
                ? {}
                : {
                      exits: slot.pool(fluidExitSchema(MPMFluidSchema).name, {
                          optional: true,
                          access: 'readWrite',
                      }),
                  }),
            // Os corpos donos como o solver rígido os deixa; a reação (P7) é aplicada depois, pelo `RigidReactionFlow`.
            bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
            collision: slot.singleton(CollisionScene.schema),
            work: slot.work(() => work),
        };
        this.bodyType = ctx.bodyType ?? 'MPMFluidSchema';
        this.fluid = this.bodyType === MPMFluidSchema.name;
        this.minSubsteps = Math.max(1, options.substeps ?? 1);
        const physics = ParticlePhysics.defaults;
        this.grid = physics.gridFor(physics.mpmCellSize);
        this.gridKey = gridKeyOf(this.grid);
        // A grade do domínio: uma célula por nó, pela grade atual da física.
        work.use({
            descriptors: () => [
                {
                    id: 'mpm_grid',
                    role: 'storage-rw',
                    schema: MPMGridNodeSchema,
                    upload: 'never',
                    count: this.gridCellCount(),
                },
            ],
        });
        this.params = new PerStepUniforms(this.work, {
            id: 'mpm_params',
            schema: MPMSimParamsSchema,
        });
        this.params.reserve(1);
        this.rebase = new ParticleRebase(
            this.work,
            this.bodyType === MPMSoftSchema.name ? MPMSoftSchema : MPMFluidSchema,
        );
        this.materials = new MaterialTable(this.work, {
            discriminator: 'mpm_materials',
            schema: MPMMaterialRowSchema,
        });
        this.pipelines = [
            PARTICLE_REBASE,
            {
                id: 'mpm_clear_grid',
                role: 'compute',
                shader: mpmClearGrid,
                entryPoints: ['mpm_clear_grid_main'],
            },
            {
                id: 'mpm_p2g',
                role: 'compute',
                shader: mpmP2G,
                entryPoints: ['mpm_p2g_main'],
            },
            {
                id: 'mpm_grid_update',
                role: 'compute',
                shader: mpmGridUpdate,
                entryPoints: ['mpm_grid_update_main'],
            },
            {
                id: 'mpm_g2p',
                role: 'compute',
                shader: mpmG2P,
                entryPoints: ['mpm_g2p_main'],
            },
            {
                id: 'mpm_particle_collision',
                role: 'compute',
                shader: mpmParticleCollision,
                entryPoints: ['mpm_particle_collision_main'],
            },
            // A retirada no domínio aberto do fluido, com a saída gravada (spec 047, C33); o sólido não tem as saídas.
            ...(this.bodyType === MPMFluidSchema.name
                ? [
                      {
                          id: 'mpm_exit',
                          role: 'compute' as const,
                          shader: mpmExit,
                          entryPoints: ['mpm_exit_main'],
                      },
                  ]
                : []),
        ];
        const colliders = {
            to: 'running' as const,
            run: () => {
                this.paramsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                // O trabalho já está na cena: a tabela por corpo (fonte privada) liga ao que a C2 alocou.
                slotsResolved: {
                    to: 'running',
                    run: (_e, c) => {
                        c.bind(new Map([[mpmMaterialRows, this.materials.buffer]]));
                        this.paramsDirty = true;
                    },
                },
                slotChanged: colliders,
                poolReallocated: colliders,
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'running',
                    run: (_e, c) => {
                        // Nada por quadro: a grade e os parâmetros só com um evento, ou com outra contagem, outro passo
                        // ou outro teto de passos; por quadro, só as iterações a gravar.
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
    dispatch(frame: Frame, bound: BoundFlow<MPMSlots>): void {
        const iterations = this.substepCount(bound);
        if (iterations === 0) return;
        this.recordBegin(frame, bound);
        for (let i = 0; i < iterations; i++) this.recordSubstep(frame, bound, i);
    }

    /** Os subpassos do quadro (0 sem partículas ou sem passo). */
    substepCount(bound: BoundFlow): number {
        return (bound as BoundFlow<MPMSlots>).slots.bodies.count === 0 ? 0 : this.iterations;
    }

    /** Antes dos subpassos: as partículas de outro bloco passam à âncora do domínio (spec 044). */
    recordBegin(frame: Frame, bound: BoundFlow): void {
        const b = bound as BoundFlow<MPMSlots>;
        const rebase = b.compute(PARTICLE_REBASE.id);
        frame.compute('MPMFlow.rebase', (pass) => {
            pass.bind.setPipeline(rebase.spec);
            rebase.bindTo(pass.bind);
            pass.dispatch.invocations(b.slots.bodies.count, WORKGROUP_SIZE.value);
        });
    }

    /** O subpasso `i`: limpar a grade, partículas para a grade, a grade, a grade para as partículas, a colisão. */
    recordSubstep(frame: Frame, bound: BoundFlow, i: number): void {
        const b = bound as BoundFlow<MPMSlots>;
        const count = b.slots.bodies.count;
        const cells = this.gridCellCount();
        const offset = [this.params.offset(i)];
        const run = (label: string, id: string, invocations: number): void => {
            const p = b.compute(id);
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                // Grupo dos parâmetros (`draw`) com o offset dinâmico da iteração; demais grupos sem offset.
                p.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(invocations, WORKGROUP_SIZE.value);
            });
        };
        run('MPMFlow.clear_grid', 'mpm_clear_grid', cells);
        run('MPMFlow.p2g', 'mpm_p2g', count);
        run('MPMFlow.grid_update', 'mpm_grid_update', cells);
        run('MPMFlow.g2p', 'mpm_g2p', count);
        if (this.fluid) run('MPMFlow.exit', 'mpm_exit', count);
        run('MPMFlow.collision', 'mpm_particle_collision', count);
    }

    private gridCellCount(): number {
        return this.grid.gridDim[0] * this.grid.gridDim[1] * this.grid.gridDim[2];
    }

    /** Solta a escuta do barramento. */
    override dispose(): void {
        this.stopListening();
    }

    /**
     * Quando um evento marca: a grade pela física (recriada e religada quando muda), os substeps pelo passo estável e
     * uma região de `MPMSimParams` por iteração que um quadro pode ter (o teto de passos do relógio). A duração do
     * substep e o tempo dos campos saem do relógio da cena nos kernels (`step_clock.wgsl`); cada região leva só a
     * iteração dela.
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
        const grid = physics.gridFor(physics.mpmCellSize);
        const key = gridKeyOf(grid);
        if (key !== this.gridKey) {
            this.grid = grid;
            this.gridKey = key;
            // A C2 realoca a grade e religa o fornecedor do trabalho.
            this.work.work.refresh();
        }
        // O passo estável do domínio e o de cada material presente (spec 045, T084): a onda mais rápida manda.
        const fluid = this.bodyType === MPMFluidSchema.name;
        const present = this.materials.materialsOf(this.world, bound.slots.bodies);
        const stableDt = Math.min(
            physics.mpmStableDt,
            ...present.map((m) => physics.mpmStableDtOf(m, fluid)),
        );
        // A escala do ponto fixo pela partícula mais pesada (`MPM_FIXED_UNITS`).
        const heaviest = Math.max(
            physics.particleMass,
            ...present.map((m) => m.density * physics.particleVolume),
        );
        const substeps = ParticlePhysics.substepsFor(time.stepDt, stableDt, this.minSubsteps);
        this.substeps = substeps;
        const iterations = this.seenSteps * substeps;
        this.params.reserve(iterations);
        const accel = (
            bound.slots.gravity?.resource as GravityField | undefined
        )?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        // A tabela por corpo (spec 045): a massa da partícula e as constantes da lei do material de cada corpo.
        if (
            this.materials.rebuild(this.world, bound.slots.bodies, (m, slot) =>
                physics.mpmRow(m, slot),
            )
        )
            ctx.bind(new Map([[mpmMaterialRows, this.materials.buffer]]));
        const count = bound.slots.bodies.count;
        this.seenCount = count;
        this.rebase.write(count, physics.anchor);
        for (let i = 0; i < iterations; i++) {
            this.params.write(i, {
                gravity: [accel[0] ?? 0, accel[1] ?? -9.81, accel[2] ?? 0],
                dt_sub: time.stepDt / substeps,
                fixed_scale: MPM_FIXED_UNITS / heaviest,
                particle_volume: physics.particleVolume,
                particle_count: count,
                grid_x: this.grid.gridDim[0],
                grid_y: this.grid.gridDim[1],
                grid_z: this.grid.gridDim[2],
                // A âncora do domínio (spec 044): as posições e a grade são locais a ela.
                anchor: [...physics.anchor, 0],
                grid_origin: this.grid.origin,
                cell_size: this.grid.cellSize,
                open_bounds: physics.openBounds ? 1 : 0,
                material_id:
                    this.bodyType === 'MPMFluidSchema' ? MPM_MATERIAL_FLUID : MPM_MATERIAL_ELASTIC,
                substep_count: substeps,
                inv_dx: 1.0 / this.grid.cellSize,
                // A iteração da região: o kernel tira dela o fim do substep (o mesmo tempo em qualquer taxa, spec 009).
                iteration: i,
                field_density: physics.particleMass / physics.particleVolume,
            });
        }
        this.params.flush(iterations);
    }
}

function gridKeyOf(grid: ReturnType<ParticlePhysics['gridFor']>): string {
    return `${grid.cellSize}|${grid.gridDim.join(',')}|${grid.origin.join(',')}`;
}
