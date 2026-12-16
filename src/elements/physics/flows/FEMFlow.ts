import { KinematicLocalSchema, KinematicTargetSchema } from '../bodies/KinematicControl';
import { bodySleepSlots } from '../sleep/shaders';
import {
    POSITION_COLLIDE,
    POSITION_PREDICT,
    POSITION_VELOCITY,
    PositionStep,
} from './PositionStep';
import { SoftSelfContact } from './SoftSelfContact';
import { SoftBodyMomentum } from './SoftBodyMomentum';
import { softFaceEdges } from '../bodies/softFaceEdges';
import { FEMFaceSchema } from '../bodies/schemas/SoftFaceSchema';
import { FEMSchema } from '../bodies/schemas/FEMSchema';
import { PARTICLE_REBASE, ParticleRebase } from './ParticleRebase';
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
    type PoolSlot,
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
    type ChannelSlot,
} from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { Time } from '../../../scene/time/Time';
import { GravityField } from '../forcefields/GravityField';
import { FEMSimParamsSchema } from '../schemas/simParams';
import { FEM_COLORING, FEM_PIECES, femSolve } from '../shaders/fem';
import { BodyPieces } from './BodyPieces';
import { SoftBodyRangeSchema } from '../energy/schemas';
import { ConstraintColoring } from './ConstraintColoring';
import { FEMBodySchema, FEMElementSchema } from '../bodies/schemas/FEMElementSchema';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../collision/CollisionScene';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import type { SubstepSolver } from '../../../scene/flows/Substeps';
import { PARTICLE_SUBSTEPS } from './particleSubsteps';

/** Opções do `FEMFlow`. */
export interface FEMFlowOptions {
    /** Substeps por passo de física (padrão 1). O passo vem do `Time` da cena. */
    readonly substeps?: number;
    /**
     * Substeps por passo quando há tetraedros na cena (padrão 10): o solve elástico é de passos pequenos, uma passada
     * por substep — mais substeps, mais rígido e mais estável. Vale o maior entre este e `substeps`.
     */
    readonly elasticSubsteps?: number;
}

/** Slots do FEM. */
export interface FEMSlots extends SlotMap {
    /** O estado do sono dos corpos (spec 045, T047): o canal `BodySleep`, lido com um quadro de atraso. */
    readonly sleep: ChannelSlot<false>;
    /** Pool de corpos do `bodyType` do registro. */
    readonly bodies: BodiesSlot;
    /** Relógio da cena (passos fixos do quadro). */
    readonly time: SingletonSlot<false>;
    /** Campo de gravidade (opcional; padrão `[0, −9,81, 0]`). */
    readonly gravity: SingletonSlot<true>;
    /** Os tetraedros dos corpos e as faixas deles por corpo (opcionais: sem eles os nós só caem e colidem). */
    readonly elements: PoolSlot<true>;
    readonly femBodies: PoolSlot<true>;
    /** As faixas dos corpos moles (os pedaços dos que partem; spec 045, T091). */
    readonly ranges: PoolSlot<true>;
    /** Pools dos colliders e dos corpos donos (spec 010: os nós colidem com os colliders). */
    readonly colliderPools: PoolsSlot;
    /** O pool dos corpos rígidos donos de colliders (a pose e a velocidade que o solver rígido deixa no quadro). */
    readonly bodyPools: PoolsSlot;
    /** Entidades com collider. */
    readonly collision: SingletonSlot<false>;
    /** Os triângulos dos corpos (o autocontato, spec 046 T075; opcional). */
    readonly faces: PoolSlot<true>;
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

/** A ruptura e o escoamento dos tetraedros no fim de cada passo (spec 045, T082, T090), preparado com o solve. */
const PLASTIC: PipelineDescriptor = {
    id: 'fem_element_end',
    role: 'compute',
    shader: femSolve,
    entryPoints: ['fem_element_end_main'],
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
export class FEMFlow extends Flow<FEMSlots, 'running'> implements SubstepSolver {
    readonly type = 'FEMFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        // A reação nos corpos rígidos (P7): cada solver soma a sua parte; o `RigidReactionFlow` aplica e zera.
        use.pool(RigidReactionSchema.name, { access: 'accumulate' }),
    ];
    readonly slots: FEMSlots;
    override readonly pipelines: readonly PipelineDescriptor[];
    protected readonly initialState = 'running' as const;
    protected readonly transitions: FlowTransitions<'running', TransitionContext<FEMSlots>> = {
        '*': {
            slotsResolved: {
                to: 'running',
                run: (_e, c) => {
                    // Os alvos e as posições no corpo dos cinemáticos (spec 045, T049): os pools existem mesmo sem nenhum.
                    this.resources.ensurePool(KinematicTargetSchema);
                    this.resources.ensurePool(KinematicLocalSchema);
                    this.prepareSolve(c);
                    this.paramsDirty = true;
                    this.selfContact.grid.watchOverflow(c);
                },
            },
            // O contador de estouro da grade do autocontato (spec 046, R15).
            // E o dos pedaços (spec 045, T091), na mesma espera.
            timerElapsed: {
                run: (_e, c) => {
                    this.selfContact.grid.readOverflow(c);
                    this.pieces.readOverflow(c);
                },
            },
            readDelivered: {
                run: (e, c) => {
                    if (!this.pieces.overflowDelivered(e))
                        this.selfContact.grid.overflowDelivered(e, c);
                },
            },
            slotChanged: {
                to: 'running',
                run: (_e, c) => {
                    this.prepareSolve(c);
                    this.paramsDirty = true;
                },
            },
            slotLost: 'ignore',
            pipelinesCompiled: 'ignore',
            bindGroupReplaced: 'ignore',
            poolReallocated: 'ignore',
            framePrepare: {
                to: 'running',
                run: (_e, c) => {
                    this.collide =
                        (c.bound.slots.collision.resource as CollisionScene).totalCount > 0;
                    // Nada por quadro: os parâmetros só com um evento, ou com outra contagem ou outro teto de passos.
                    const elements = c.bound.slots.elements?.count ?? 0;
                    if (
                        c.bound.slots.bodies.count !== this.seenCount
                        || (c.bound.slots.time.resource as Time).stepLimit !== this.seenSteps
                        || (c.bound.slots.time.resource as Time).stepDt !== this.seenStepDt
                        || elements !== this.seenElements
                        || (c.bound.slots.faces?.count ?? 0) !== this.seenFaces
                        || (c.bound.slots.femBodies?.count ?? 0) !== this.seenFemBodies
                    )
                        this.paramsDirty = true;
                    this.seenElements = elements;
                    this.writeParams(c);
                },
            },
        },
    };

    private readonly world: FlowContext['world'];
    private readonly resources: FlowContext['resources'];
    /** As iterações do quadro que fecham um passo (escritas com os parâmetros, por evento). */
    private stepEnds: boolean[] = [];
    /** A mudança dos nós para a âncora do domínio (a fase comum, spec 045). */
    private readonly rebase: ParticleRebase;
    /** Os parâmetros das fases comuns (predição, colisão), uma região por iteração (spec 045). */
    private readonly step: PositionStep;
    /** O autocontato dos sólidos (spec 046, T075). */
    private readonly selfContact: SoftSelfContact;
    /** A velocidade do centro de massa de cada corpo, para o quique (C23). */
    private readonly momentum: SoftBodyMomentum;
    /** O offset da região do primeiro passo (o da velocidade do centro de massa), refeito com os parâmetros. */
    private firstStep: number[] = [0];
    private seenFaces = -1;
    /** Colliders na cena no quadro: grava o passe de colisão (spec 010). */
    private collide = false;

    /** Substeps do quadro: os da base, ou os do solve elástico com tetraedros na cena. */
    private substeps: number;
    private seenStepDt = 0;
    private readonly baseSubsteps: number;
    private readonly elasticSubsteps: number;
    /** Tetraedros na cena no quadro (o solve elástico é gravado). */
    private seenElements = -1;
    private seenFemBodies = -1;
    /** A coloração dos tetraedros dos corpos na GPU (spec 045, T074), na mudança de topologia. */
    private readonly coloring: ConstraintColoring;
    /** Os pedaços dos corpos que partem (spec 045, T091). */
    private readonly pieces: BodyPieces;
    private solvePrepared = false;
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
        this.resources = ctx.resources;
        this.slots = {
            ...bodySleepSlots,
            bodies: slot.bodies(),
            time: slot.singleton(Time.schema),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            elements: slot.pool(FEMElementSchema.name, { optional: true }),
            femBodies: slot.pool(FEMBodySchema.name, { optional: true }),
            // As faixas dos corpos (os pedaços leem as partículas e os tetraedros de cada um; T091).
            ranges: slot.pool(SoftBodyRangeSchema.name, { optional: true }),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS], { access: 'read' }),
            // Os corpos donos como o solver rígido os deixa; a reação (P7) é aplicada depois, pelo `RigidReactionFlow`.
            bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
            collision: slot.singleton(CollisionScene.schema),
            faces: slot.pool(FEMFaceSchema.name, { optional: true }),
            work: slot.work(() => work),
        };
        this.baseSubsteps = Math.max(1, options.substeps ?? 1);
        this.elasticSubsteps = Math.max(this.baseSubsteps, options.elasticSubsteps ?? 10);
        this.substeps = this.baseSubsteps;
        this.params = new PerStepUniforms(wctx, {
            id: 'fem_sim_params',
            schema: FEMSimParamsSchema,
        });
        this.params.reserve(1);
        this.rebase = new ParticleRebase(wctx, FEMSchema);
        this.step = new PositionStep(wctx);
        this.selfContact = new SoftSelfContact(wctx, 'FEMFlow');
        this.momentum = new SoftBodyMomentum(wctx, 'FEMFlow');
        this.coloring = new ConstraintColoring(wctx, 'FEMFlow', FEM_COLORING);
        this.pieces = new BodyPieces(wctx, 'FEMFlow', FEM_PIECES);
        this.world = ctx.world;
        this.pipelines = [PARTICLE_REBASE, POSITION_PREDICT, POSITION_COLLIDE, POSITION_VELOCITY];
    }

    /** O grupo dos solvers de partículas que avançam juntos, subpasso a subpasso (spec 045, T051b). */
    readonly substepGroup = PARTICLE_SUBSTEPS;

    /** Grava as iterações do quadro com a região de parâmetros de cada uma (em sequência; fora do grupo). */
    dispatch(frame: Frame, bound: BoundFlow<FEMSlots>): void {
        const iterations = this.substepCount(bound);
        if (iterations === 0) return;
        this.recordBegin(frame, bound);
        for (let i = 0; i < iterations; i++) this.recordSubstep(frame, bound, i);
    }

    /** Os subpassos do quadro (0 sem nós ou sem passo). */
    substepCount(bound: BoundFlow): number {
        const b = bound as BoundFlow<FEMSlots>;
        return b.slots.bodies.count === 0 ? 0 : this.iterations(b);
    }

    /** Antes dos subpassos: os nós de outro bloco passam à âncora do domínio (spec 044). */
    recordBegin(frame: Frame, bound: BoundFlow): void {
        const b = bound as BoundFlow<FEMSlots>;
        // Os tetraedros dos corpos que entraram, coloridos e ordenados por cor (uma vez, na mudança de topologia).
        this.coloring.record(frame, b.pipelines);
        // Os pedaços dos corpos que partiram no quadro anterior (spec 045, T091).
        this.pieces.record(frame, b.pipelines);
        const rebase = b.compute(PARTICLE_REBASE.id);
        frame.compute('FEMFlow.rebase', (pass) => {
            pass.bind.setPipeline(rebase.spec);
            rebase.bindTo(pass.bind);
            pass.dispatch.invocations(b.slots.bodies.count, WORKGROUP_SIZE.value);
        });
        // A velocidade do centro de massa de cada corpo, para o quique da colisão (C23).
        if (this.collide)
            this.momentum.record(frame, b.pipelines, this.firstStep, b.slots.bodies.count);
    }

    /** O subpasso `i`: predição, solve elástico, autocontato, colisão e velocidade. */
    recordSubstep(frame: Frame, bound: BoundFlow, i: number): void {
        const b = bound as BoundFlow<FEMSlots>;
        const count = b.slots.bodies.count;
        const predict = b.compute(POSITION_PREDICT.id);
        const velocity = b.compute(POSITION_VELOCITY.id);
        const collide = b.compute(POSITION_COLLIDE.id);
        const prepared = b.pipelines.get(SOLVE.id);
        const femBodies = b.slots.femBodies?.count ?? 0;
        const solve =
            prepared?.role === 'compute'
            && prepared.ready
            && femBodies > 0
            && (b.slots.elements?.count ?? 0) > 0
                ? prepared
                : undefined;
        const offset = [this.params.offset(0)];
        // As fases comuns (predição, colisão) leem os parâmetros do passo, uma região por iteração.
        const step = [this.step.offset(i)];
        frame.compute('FEMFlow.predict', (pass) => {
            pass.bind.setPipeline(predict.spec);
            predict.bindTo(pass.bind, { draw: step });
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        });
        if (solve !== undefined)
            // Um grupo de trabalho por corpo: as cores dos tetraedros dentro dele (Gauss-Seidel por cor).
            frame.compute('FEMFlow.solve', (pass) => {
                pass.bind.setPipeline(solve.spec);
                solve.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(femBodies * BODY_THREADS, BODY_THREADS);
            });
        // O autocontato (vértice contra triângulo, aresta contra aresta), depois do solve elástico.
        this.selfContact.record(frame, b.pipelines, step, count);
        if (this.collide)
            frame.compute('FEMFlow.collide', (pass) => {
                pass.bind.setPipeline(collide.spec);
                collide.bindTo(pass.bind, { draw: step });
                pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
            });
        frame.compute('FEMFlow.velocity_update', (pass) => {
            pass.bind.setPipeline(velocity.spec);
            velocity.bindTo(pass.bind, { draw: step });
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        });
        // No fim do passo, a ruptura e o escoamento dos tetraedros sobre as posições resolvidas (T082, T090).
        const plastic = b.pipelines.get(PLASTIC.id);
        if (
            solve !== undefined
            && this.stepEnds[i] === true
            && plastic?.role === 'compute'
            && plastic.ready
        ) {
            frame.compute('FEMFlow.element_end', (pass) => {
                pass.bind.setPipeline(plastic.spec);
                plastic.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(b.slots.elements!.count, WORKGROUP_SIZE.value);
            });
        }
    }

    /** O pipeline do solve elástico segue os pools dos tetraedros: preparado quando existem, solto quando somem. */
    private prepareSolve(ctx: Ctx): void {
        const has =
            ctx.bound.slots.elements !== undefined && ctx.bound.slots.femBodies !== undefined;
        if (has === this.solvePrepared) return;
        this.solvePrepared = has;
        if (has) {
            ctx.prepare(SOLVE);
            ctx.prepare(PLASTIC);
        } else {
            ctx.release(SOLVE.id);
            ctx.release(PLASTIC.id);
        }
    }

    private iterations(bound: BoundFlow<FEMSlots>): number {
        return (bound.slots.time.resource as Time).steps * this.substeps;
    }

    /** Solta a escuta do barramento. */
    override dispose(): void {
        this.stopListening();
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
        const time = bound.slots.time.resource as Time;
        this.seenSteps = time.stepLimit;
        this.seenStepDt = time.stepDt;
        // Com tetraedros, os substeps do solve elástico (passos pequenos). O corpo rígido para o tamanho dos elementos
        // dele ganha passadas dentro do subpasso (C28; `FEMBody.stable_dt`, no solve); o que escoa pede também os
        // subpassos do passo estável dele: o escoamento depende do caminho, e o impacto com o subpasso longo
        // dissipava mais que a energia da queda (o bloco de massa de modelar do `mechanics`).
        this.substeps =
            (bound.slots.elements?.count ?? 0) > 0
                ? ParticlePhysics.substepsFor(
                      time.stepDt,
                      plasticStableDt(this.world),
                      this.elasticSubsteps,
                  )
                : this.baseSubsteps;
        const iterations = this.seenSteps * this.substeps;
        // As iterações que fecham um passo (o escoamento dos tetraedros roda depois delas; T082).
        this.stepEnds = Array.from({ length: iterations }, (_, i) => (i + 1) % this.substeps === 0);
        const accel = (
            bound.slots.gravity?.resource as GravityField | undefined
        )?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        const count = bound.slots.bodies.count;
        this.seenCount = count;
        const anchor = ParticlePhysics.of(this.world).anchor;
        this.rebase.write(count, anchor);
        this.step.write(iterations, {
            gravity: accel,
            substeps: this.substeps,
            anchor,
            count,
            // Raio dos nós na colisão com os colliders (spec 010).
            radius: SoftBody.CONTACT_RADIUS,
            fieldDensity: 0,
        });
        // O que o solve elástico lê não muda de uma iteração para a outra: uma região só.
        this.params.write(0, { substeps: this.substeps });
        this.params.flush(1);
        const faces = bound.slots.faces?.count ?? 0;
        this.seenFaces = faces;
        this.selfContact.prepare(ctx, faces, count, softFaceEdges(this.world, 'FEM'), iterations);
        this.momentum.prepare(ctx);
        this.firstStep = [this.step.offset(0)];
        const femBodies = bound.slots.femBodies?.count ?? 0;
        this.seenFemBodies = femBodies;
        this.coloring.prepare(ctx, [bound.slots.elements?.count ?? 0], count, femBodies);
        // Os pedaços dos corpos que partem (spec 045, T091).
        this.pieces.prepare(
            ctx,
            BodyPieces.breakableIn(this.world, bound.slots.bodies),
            count,
            bound.slots.ranges?.count ?? 0,
        );
    }
}

/**
 * O menor passo estável do solve elástico entre os corpos FEM que escoam (C28; `SoftBody.elasticStableDt` dos corpos com
 * escoamento no material). `Infinity` sem eles.
 */
function plasticStableDt(world: FlowContext['world']): number {
    let dt = Infinity;
    for (const record of world.allRecords())
        for (const r of record.resources)
            if (
                r instanceof SoftBody
                && r.algorithm === 'FEM'
                && (r.material?.data.yield_stress ?? 0) > 0
            )
                dt = Math.min(dt, r.elasticStableDt);
    return dt;
}
