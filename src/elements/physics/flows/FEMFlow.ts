import { ParticlePhysics } from '../ParticlePhysics';
import { SoftBody } from '../bodies/SoftBody';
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
    type EntitiesSlot,
    type PoolSlot,
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { Time } from '../../../scene/time/Time';
import { GravityField } from '../forcefields/GravityField';
import { FEMSimParamsSchema } from '../schemas/simParams';
import { femRebase, femCollide, femPredict, femSolve, femVelocityUpdate } from '../shaders/fem';
import { FEMBodySchema, FEMElementSchema } from '../bodies/schemas/FEMElementSchema';
import { Collider } from '../colliders/Collider';
import { COLLIDER_POOL_KEYS, ColliderSet } from '../colliders/ColliderSet';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';

/** Opções do `FEMFlow`. */
export interface FEMFlowOptions {
    /** Substeps por passo de física (padrão 1). O passo vem do `Time` da cena. */
    readonly substeps?: number;
    /**
     * Substeps por passo quando há tetraedros na cena (padrão 10): o solve elástico é de passos pequenos, uma passada
     * por substep — mais substeps, mais rígido e mais estável. Vale o maior entre este e `substeps`.
     */
    readonly elasticSubsteps?: number;
    /** Primeiro parâmetro de Lamé μ (rigidez ao cisalhamento, Pa). Padrão 5e3. */
    readonly mu?: number;
    /** Segundo parâmetro de Lamé λ (resistência à variação de volume, Pa). Padrão 5e3. */
    readonly lambda?: number;
    /** Amortecimento da velocidade por passo, em [0, 1]. Padrão 0,05. */
    readonly damping?: number;
}

/** Slots do FEM. */
export interface FEMSlots extends SlotMap {
    /** Pool de corpos do `bodyType` do registro. */
    readonly bodies: BodiesSlot;
    /** Relógio da cena (passos fixos do quadro). */
    readonly time: SingletonSlot<false>;
    /** Campo de gravidade (opcional; padrão `[0, −9,81, 0]`). */
    readonly gravity: SingletonSlot<true>;
    /** Os tetraedros dos corpos e as faixas deles por corpo (opcionais: sem eles os nós só caem e colidem). */
    readonly elements: PoolSlot<true>;
    readonly femBodies: PoolSlot<true>;
    /** Pools dos colliders e dos corpos donos (spec 010: os nós colidem com os colliders). */
    readonly colliderPools: PoolsSlot;
    /** O pool dos corpos rígidos donos de colliders (a pose e a velocidade que o solver rígido deixa no quadro). */
    readonly bodyPools: PoolsSlot;
    /** Entidades com collider. */
    readonly colliders: EntitiesSlot;
    /** O espaço de trabalho do solver: parâmetros por iteração e colliders (spec 039). */
    readonly work: WorkSlot<FEMWork>;
}

/** Resource de trabalho do `FEMFlow` (spec 039). */
class FEMWork extends FlowWork {
    static readonly schema = new StructSchema('FEMWork', {});
}

type Ctx = TransitionContext<FEMSlots>;

/** Invocações do grupo de um corpo no solve elástico (`FEM_BODY_THREADS`, `fem_solve.wgsl`). */
const BODY_THREADS = 256;
/** O solve elástico, preparado só com os pools dos tetraedros na cena. */
const SOLVE: PipelineDescriptor = {
    id: 'fem_solve',
    role: 'compute',
    shader: femSolve,
    entryPoints: ['fem_solve_main'],
};

/**
 * FEMFlow — corpos macios por elementos finitos (predição, solve elástico dos tetraedros, colisão e atualização de
 * velocidade). Com tetraedros na cena (`SoftBody({ tetrahedra })`), o solve Neo-Hookeano por restrições roda uma
 * passada por substep (`elasticSubsteps`); sem eles, os nós só caem e colidem. O quadro executa
 * `time.steps × substeps` iterações, cada uma com a sua região de `FEMSimParams` (`dt_sub = stepDt / substeps`,
 * `dt_frame = stepDt`) ligada por offset dinâmico.
 *
 * Slots: o pool de nós do `bodyType` do registro, o `Time` e o `GravityField` (opcional). Pipelines declarados (o pool vem
 * do slot `bodies`); parâmetros por iteração escritos em `framePrepare` — o `dispatch` só grava.
 */
export class FEMFlow extends Flow<FEMSlots, 'running'> {
    readonly type = 'FEMFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        // A reação nos corpos rígidos (P7): cada solver soma a sua parte; o `RigidReactionFlow` aplica e zera.
        use.pool(RigidReactionSchema.name, { access: 'readWrite', scope: 'entities' }),
    ];
    readonly slots: FEMSlots;
    override readonly pipelines: readonly PipelineDescriptor[];
    protected readonly initialState = 'running' as const;
    protected readonly transitions: FlowTransitions<'running', TransitionContext<FEMSlots>> = {
        '*': {
            slotsResolved: {
                to: 'running',
                run: (_e, c) => {
                    this.prepareSolve(c);
                    this.refreshColliders(c);
                    this.paramsDirty = true;
                },
            },
            slotChanged: {
                to: 'running',
                run: (_e, c) => {
                    this.prepareSolve(c);
                    this.refreshColliders(c);
                    this.paramsDirty = true;
                },
            },
            // Entidades com collider entram/saem em massa: só marca; a reconstrução é uma por quadro.
            entitiesChanged: {
                to: 'running',
                run: () => {
                    this.colliderSet.markDirty();
                },
            },
            slotLost: 'ignore',
            pipelinesCompiled: 'ignore',
            bindGroupReplaced: 'ignore',
            poolReallocated: {
                to: 'running',
                run: (e, c) => {
                    if (e.type === 'poolReallocated') this.colliderSet.onPoolReallocated(e.poolKey);
                    this.syncColliders(c);
                },
            },
            framePrepare: {
                to: 'running',
                run: (_e, c) => {
                    this.syncColliders(c);
                    this.collide = this.colliderSet.totalCount > 0;
                    // Nada por quadro: os parâmetros só com um evento, ou com outra contagem ou outro teto de passos.
                    const elements = c.bound.slots.elements?.count ?? 0;
                    if (
                        c.bound.slots.bodies.count !== this.seenCount
                        || this.stepLimit(c.bound) !== this.seenSteps
                        || elements !== this.seenElements
                    )
                        this.paramsDirty = true;
                    // Com tetraedros, os substeps do solve elástico (passos pequenos).
                    this.seenElements = elements;
                    this.substeps = elements > 0 ? this.elasticSubsteps : this.baseSubsteps;
                    this.writeParams(c);
                },
            },
        },
    };

    private readonly colliderSet: ColliderSet;
    private readonly world: FlowContext['world'];
    /** Colliders na cena no quadro: grava o passe de colisão (spec 010). */
    private collide = false;

    /** Substeps do quadro: os da base, ou os do solve elástico com tetraedros na cena. */
    private substeps: number;
    private readonly baseSubsteps: number;
    private readonly elasticSubsteps: number;
    /** Tetraedros na cena no quadro (o solve elástico é gravado). */
    private seenElements = -1;
    private solvePrepared = false;
    private readonly mu: number;
    private readonly lambda: number;
    private readonly damping: number;
    private readonly params: PerStepUniforms;
    /**
     * Os parâmetros das iterações esperam ser escritos: só um evento os marca (os slots, a gravidade enviada) — e o que
     * o motor não avisa, visto por comparação (a contagem do pool, o teto de passos do relógio).
     */
    private paramsDirty = true;
    private seenCount = -1;
    private seenSteps = -1;
    private readonly stopListening: () => void;

    constructor(ctx: FlowContext, options: FEMFlowOptions = {}) {
        super();
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof GravityField) this.paramsDirty = true;
        });
        const work = new FEMWork();
        const wctx: WorkContext = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            bodies: slot.bodies(),
            time: slot.singleton(Time.schema),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            elements: slot.pool(FEMElementSchema.name, { optional: true }),
            femBodies: slot.pool(FEMBodySchema.name, { optional: true }),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS], { access: 'read' }),
            // Os corpos donos como o solver rígido os deixa; a reação (P7) é aplicada depois, pelo `RigidReactionFlow`.
            bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
            colliders: slot.entities({ all: [Collider] }),
            work: slot.work(() => work),
        };
        this.baseSubsteps = Math.max(1, options.substeps ?? 1);
        this.elasticSubsteps = Math.max(this.baseSubsteps, options.elasticSubsteps ?? 10);
        this.substeps = this.baseSubsteps;
        this.mu = options.mu ?? 5e3;
        this.lambda = options.lambda ?? 5e3;
        this.damping = options.damping ?? 0.05;
        this.params = new PerStepUniforms(wctx, {
            id: 'fem_sim_params',
            schema: FEMSimParamsSchema,
        });
        this.params.reserve(this.substeps);
        this.colliderSet = new ColliderSet(wctx, ctx.world, { discriminator: 'fem_colliders' });
        this.world = ctx.world;
        this.pipelines = [
            {
                id: 'fem_rebase',
                role: 'compute',
                shader: femRebase,
                entryPoints: ['fem_rebase_main'],
            },
            {
                id: 'fem_predict',
                role: 'compute',
                shader: femPredict,
                entryPoints: ['fem_predict_main'],
            },
            {
                id: 'fem_collide',
                role: 'compute',
                shader: femCollide,
                entryPoints: ['fem_collide_main'],
            },
            {
                id: 'fem_velocity_update',
                role: 'compute',
                shader: femVelocityUpdate,
                entryPoints: ['fem_velocity_update_main'],
            },
        ];
    }

    /** Grava as iterações do quadro com a região de parâmetros de cada uma. */
    dispatch(frame: Frame, bound: BoundFlow<FEMSlots>): void {
        const iterations = this.iterations(bound);
        const count = bound.slots.bodies.count;
        if (iterations === 0 || count === 0) return;
        const predict = bound.compute('fem_predict');
        const velocity = bound.compute('fem_velocity_update');
        const collide = bound.compute('fem_collide');
        const prepared = bound.pipelines.get(SOLVE.id);
        const femBodies = bound.slots.femBodies?.count ?? 0;
        const solve =
            prepared?.role === 'compute'
            && prepared.ready
            && femBodies > 0
            && (bound.slots.elements?.count ?? 0) > 0
                ? prepared
                : undefined;
        // Os nós de outro bloco passam à âncora do domínio antes do passo (spec 044).
        const rebase = bound.compute('fem_rebase');
        frame.compute('FEMFlow.rebase', (pass) => {
            pass.bind.setPipeline(rebase.spec);
            rebase.bindTo(pass.bind, { draw: [this.params.offset(0)] });
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        });
        for (let i = 0; i < iterations; i++) {
            const offset = [this.params.offset(i)];
            frame.compute('FEMFlow.predict', (pass) => {
                pass.bind.setPipeline(predict.spec);
                predict.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
            });
            if (solve !== undefined)
                // Um grupo de trabalho por corpo: as cores dos tetraedros dentro dele (Gauss-Seidel por cor).
                frame.compute('FEMFlow.solve', (pass) => {
                    pass.bind.setPipeline(solve.spec);
                    solve.bindTo(pass.bind, { draw: offset });
                    pass.dispatch.invocations(femBodies * BODY_THREADS, BODY_THREADS);
                });
            if (this.collide)
                frame.compute('FEMFlow.collide', (pass) => {
                    pass.bind.setPipeline(collide.spec);
                    collide.bindTo(pass.bind, { draw: offset });
                    pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
                });
            frame.compute('FEMFlow.velocity_update', (pass) => {
                pass.bind.setPipeline(velocity.spec);
                velocity.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
            });
        }
    }

    /** O pipeline do solve elástico segue os pools dos tetraedros: preparado quando existem, solto quando somem. */
    private prepareSolve(ctx: Ctx): void {
        const has =
            ctx.bound.slots.elements !== undefined && ctx.bound.slots.femBodies !== undefined;
        if (has === this.solvePrepared) return;
        this.solvePrepared = has;
        if (has) ctx.prepare(SOLVE);
        else ctx.release(SOLVE.id);
    }

    /** Mapas de dono e contagens dos colliders; religa as fontes do grupo de colliders. */
    private refreshColliders(ctx: Ctx): void {
        this.colliderSet.markDirty();
        this.syncColliders(ctx);
    }

    /** Reconstrói os mapas de dono se sujos e religa as fontes que mudaram. */
    private syncColliders(ctx: Ctx): void {
        if (this.colliderSet.refresh()) ctx.bind(this.colliderSet.sources());
    }

    private iterations(bound: BoundFlow<FEMSlots>): number {
        return (bound.slots.time.resource as Time).steps * this.substeps;
    }

    /** Solta a escuta do barramento. */
    override dispose(): void {
        this.stopListening();
    }

    /** O teto de passos de física por quadro do relógio (um, com passo variável). */
    private stepLimit(bound: BoundFlow<FEMSlots>): number {
        const time = bound.slots.time.resource as Time;
        return time.fixedDt === undefined ? 1 : time.maxStepsPerFrame;
    }

    /**
     * Uma região de `FEMSimParams` por iteração que um quadro pode ter (o teto de passos do relógio), escritas quando um
     * evento marca: a duração do substep e o tempo dos campos saem do relógio da cena nos kernels (`step_clock.wgsl`), e
     * cada região leva só a iteração dela. O buffer cresce aqui, fora da gravação.
     */
    private writeParams(ctx: Ctx): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const bound = ctx.bound;
        this.seenSteps = this.stepLimit(bound);
        const iterations = this.seenSteps * this.substeps;
        // Uma região por iteração (a C2 realoca e religa o fornecedor do trabalho quando cresce).
        this.params.reserve(iterations);
        const accel = (
            bound.slots.gravity?.resource as GravityField | undefined
        )?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        const count = bound.slots.bodies.count;
        this.seenCount = count;
        for (let i = 0; i < iterations; i++) {
            this.params.write(i, {
                gravity: [accel[0] ?? 0, accel[1] ?? -9.81, accel[2] ?? 0],
                substeps: this.substeps,
                // A âncora do domínio das partículas (spec 044): as posições dos nós são locais a ela.
                anchor: [...ParticlePhysics.of(this.world).anchor, 0],
                mu: this.mu,
                lambda: this.lambda,
                damping: this.damping,
                alpha_h: 1.0 / Math.max(this.lambda + 2 * this.mu, 1e-6),
                alpha_d: 1.0 / Math.max(this.mu, 1e-6),
                restitution: 0.2,
                // Raio dos nós na colisão com os colliders (spec 010).
                collision_radius: SoftBody.CONTACT_RADIUS,
                node_count: count,
                solve_iters: 4,
                // A iteração da região: o kernel tira dela o fim do substep (o mesmo tempo em qualquer taxa, spec 009).
                iteration: i,
                field_density: 0,
            });
        }
        this.params.flush(iterations);
    }
}
