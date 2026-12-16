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
import { XPBDFaceSchema } from '../bodies/schemas/SoftFaceSchema';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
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
import { BendingConstraintSchema } from '../constraints/BendingConstraint';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import { GravityField } from '../forcefields/GravityField';
import { SimParamsSchema } from '../schemas/simParams';
import {
    XPBD_COLORING,
    XPBD_PIECES,
    xpbdDistanceSolve,
    xpbdRodSolve,
    xpbdShellSolve,
} from '../shaders/xpbd';
import { ConstraintColoring } from './ConstraintColoring';
import { BodyPieces } from './BodyPieces';
import { RodScratchSchema, RodSegmentSchema } from '../constraints/TorsionConstraint';
import { VolumeConstraintSchema } from '../constraints/VolumeConstraint';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../collision/CollisionScene';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { SoftBodyRangeSchema } from '../energy/schemas';
import type { SubstepSolver } from '../../../scene/flows/Substeps';
import { PARTICLE_SUBSTEPS } from './particleSubsteps';

/** Iterações das restrições por substep (medido: com 1 o pano preso por dois cantos ganha energia; com 4, ≤ 1 %). */
const SOLVER_ITERATIONS = 4;
/** Invocações do grupo de um corpo nas restrições (`XPBD_BODY_THREADS`, `distance_solve.wgsl`). */
const BODY_THREADS = 256;

/** Opções do `XPBDFlow`. */
export interface XPBDFlowOptions {
    /** Pool das restrições de distância (padrão `DistanceConstraint`). */
    readonly constraintPoolKey?: string;
    /** Substeps por passo de física (padrão 8). O passo vem do `Time` da cena. */
    readonly substeps?: number;
    /** Iterações do solver de restrições por substep (padrão 1). */
    readonly solverIters?: number;
}

/** Slots do XPBD. */
export interface XPBDSlots extends SlotMap {
    /** O estado do sono dos corpos (spec 045, T047): o canal `BodySleep`, lido com um quadro de atraso. */
    readonly sleep: ChannelSlot<false>;
    /** Pool de corpos do `bodyType` do registro. */
    readonly bodies: BodiesSlot;
    /** Relógio da cena (passos fixos do quadro). */
    readonly time: SingletonSlot<false>;
    /** Pool das restrições de distância (opcional). */
    readonly constraints: PoolSlot<true>;
    /** As faixas dos corpos moles (um grupo de trabalho por corpo nas restrições; spec 034 T061b). */
    readonly ranges: PoolSlot<true>;
    /** Campo de gravidade (opcional; padrão `[0, −9,81, 0]`). */
    readonly gravity: SingletonSlot<true>;
    /** Pools dos colliders e dos corpos donos (spec 010: as partículas colidem com os colliders). */
    readonly colliderPools: PoolsSlot;
    /** O pool dos corpos rígidos donos de colliders (a pose e a velocidade que o solver rígido deixa no quadro). */
    readonly bodyPools: PoolsSlot;
    /** Entidades com collider. */
    readonly collision: SingletonSlot<false>;
    /** Os triângulos dos corpos (o autocontato, spec 046 T075; opcional). */
    readonly faces: PoolSlot<true>;
    /**
     * As dobradiças, os volumes, os segmentos das hastes e o rascunho do solver delas (spec 045, T071–T073): pools
     * garantidos pelo estágio, ligados por slot (o slot religa os pipelines quando o pool realoca).
     */
    readonly bends: PoolSlot<true>;
    readonly volumes: PoolSlot<true>;
    readonly segments: PoolSlot<true>;
    readonly rodScratch: PoolSlot<true>;
    /** O espaço de trabalho do solver: parâmetros por iteração e colliders (spec 039). */
    readonly work: WorkSlot<XPBDWork>;
}

/** Resource de trabalho do `XPBDFlow` (spec 039). */
class XPBDWork extends FlowWork {
    static readonly schema = new StructSchema('XPBDWork', {});
}

function slotsOf(constraintPoolKey: string, work: XPBDWork): XPBDSlots {
    return {
        ...bodySleepSlots,
        bodies: slot.bodies(),
        time: slot.singleton(Time.schema),
        constraints: slot.pool(constraintPoolKey, { optional: true }),
        ranges: slot.pool(SoftBodyRangeSchema.name, { optional: true }),
        gravity: slot.singleton(GravityField.schema, { optional: true }),
        colliderPools: slot.pools([...COLLIDER_POOL_KEYS], { access: 'read' }),
        // Os corpos donos como o solver rígido os deixa; a reação (P7) é aplicada depois, pelo `RigidReactionFlow`.
        bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
        collision: slot.singleton(CollisionScene.schema),
        faces: slot.pool(XPBDFaceSchema.name, { optional: true }),
        bends: slot.pool(BendingConstraintSchema.name, { optional: true }),
        volumes: slot.pool(VolumeConstraintSchema.name, { optional: true }),
        segments: slot.pool(RodSegmentSchema.name, { optional: true }),
        rodScratch: slot.pool(RodScratchSchema.name, { optional: true }),
        work: slot.work(() => work),
    };
}

type Ctx = TransitionContext<XPBDSlots>;

/** Pipelines de restrições (por corpo e as avulsas), preparados só com o pool de restrições. */
const DISTANCE = 'xpbd_distance_solve';
const DISTANCE_SERIAL = 'xpbd_distance_solve_serial';
/** O solver direto das hastes (uma invocação por faixa de corpo; spec 045, T072). */
const ROD = 'xpbd_rod_solve';
const SHELL = 'xpbd_shell_solve';

/**
 * XPBDFlow — corpos macios por XPBD (partículas + restrições de distância). O quadro executa `time.steps × substeps`
 * iterações (predict → solve → atualização de velocidade), cada uma com a sua região de `SimParams`
 * (`dt = time.stepDt / substeps`) ligada por offset dinâmico.
 *
 * Slots: o pool de corpos do `bodyType` do registro, o `Time`, o pool de restrições (opcional) e o `GravityField`
 * (opcional, padrão `[0, −9,81, 0]`). Os pipelines de predição e velocidade são declarados; o de restrições é
 * preparado numa transição quando o pool de restrições existe. Os parâmetros por iteração são escritos por evento
 * (o tempo e a duração do substep saem do relógio da cena nos kernels) — o `dispatch` só grava.
 */
export class XPBDFlow extends Flow<XPBDSlots, 'running'> implements SubstepSolver {
    readonly type = 'XPBDFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        // A reação nos corpos rígidos (P7): cada solver soma a sua parte; o `RigidReactionFlow` aplica e zera.
        use.pool(RigidReactionSchema.name, { access: 'accumulate' }),
    ];
    readonly slots: XPBDSlots;
    override readonly pipelines: readonly PipelineDescriptor[];
    protected readonly initialState = 'running' as const;
    protected readonly transitions: FlowTransitions<'running', TransitionContext<XPBDSlots>>;

    private readonly substeps: number;
    private readonly solverIters: number;
    private readonly params: PerStepUniforms;
    private readonly distance: PipelineDescriptor;
    private readonly distanceSerial: PipelineDescriptor;
    private readonly rodSolve: PipelineDescriptor;
    private readonly shellSolve: PipelineDescriptor;
    /** Há hastes de Cosserat na cena (spec 045, T072). */
    private rods = false;
    private shells = false;
    /** Colliders na cena no quadro: grava o passe de colisão (spec 010). */
    private collide = false;
    /** Há restrições avulsas na cena (a cor serial; spec 034 T061b). */
    private serial = false;
    /**
     * Os parâmetros das iterações esperam ser escritos: só um evento os marca (os slots, a gravidade enviada) — e o que
     * o motor não avisa, visto por comparação (as contagens dos pools, o teto de passos do relógio).
     */
    private paramsDirty = true;
    private seenCount = -1;
    private seenConstraints = -1;
    private seenSteps = -1;
    private readonly stopListening: () => void;
    private readonly world: FlowContext['world'];
    /** A mudança das partículas para a âncora do domínio (a fase comum, spec 045). */
    private readonly rebase: ParticleRebase;
    /** Os parâmetros das fases comuns (predição, colisão), uma região por iteração (spec 045). */
    private readonly step: PositionStep;
    /** O autocontato dos tecidos (spec 046, T075). */
    private readonly selfContact: SoftSelfContact;
    /** A velocidade do centro de massa de cada corpo, para o quique (C23). */
    private readonly momentum: SoftBodyMomentum;
    /** O offset da região do primeiro passo (o da velocidade do centro de massa), refeito com os parâmetros. */
    private firstStep: number[] = [0];
    private seenFaces = -1;
    /** A coloração das restrições dos corpos na GPU (spec 045, T074), na mudança de topologia. */
    private readonly coloring: ConstraintColoring;
    /** Os pedaços dos corpos que partem (spec 045, T091). */
    private readonly pieces: BodyPieces;
    private readonly resources: FlowContext['resources'];
    private seenBends = -1;
    private seenVolumes = -1;
    private seenRanges = -1;

    constructor(ctx: FlowContext, options: XPBDFlowOptions = {}) {
        super();
        const work = new XPBDWork();
        const wctx: WorkContext = { core: ctx.core, resources: ctx.resources, work };
        const resources = ctx.resources;
        const constraintPoolKey = options.constraintPoolKey ?? DistanceConstraint.schema.name;
        this.substeps = Math.max(1, options.substeps ?? 8);
        this.solverIters = Math.max(1, options.solverIters ?? SOLVER_ITERATIONS);
        this.slots = slotsOf(constraintPoolKey, work);
        this.params = new PerStepUniforms(wctx, { id: 'xpbd_sim_params', schema: SimParamsSchema });
        this.params.reserve(1);
        this.rebase = new ParticleRebase(wctx, XPBDSoftSchema);
        this.step = new PositionStep(wctx);
        this.selfContact = new SoftSelfContact(wctx, 'XPBDFlow');
        this.momentum = new SoftBodyMomentum(wctx, 'XPBDFlow');
        this.coloring = new ConstraintColoring(wctx, 'XPBDFlow', XPBD_COLORING);
        this.pieces = new BodyPieces(wctx, 'XPBDFlow', XPBD_PIECES);
        this.resources = resources;
        this.world = ctx.world;
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof GravityField) this.paramsDirty = true;
        });
        this.pipelines = [PARTICLE_REBASE, POSITION_PREDICT, POSITION_COLLIDE, POSITION_VELOCITY];
        this.distance = {
            id: DISTANCE,
            role: 'compute',
            shader: xpbdDistanceSolve,
            entryPoints: ['distance_solve_body_main'],
        };
        this.distanceSerial = {
            id: DISTANCE_SERIAL,
            role: 'compute',
            shader: xpbdDistanceSolve,
            entryPoints: ['distance_solve_serial_main'],
        };
        this.rodSolve = {
            id: ROD,
            role: 'compute',
            shader: xpbdRodSolve,
            entryPoints: ['rod_solve_main'],
        };
        this.shellSolve = {
            id: SHELL,
            role: 'compute',
            shader: xpbdShellSolve,
            entryPoints: ['shell_solve_main'],
        };
        const constraints = {
            to: 'running' as const,
            run: (_e: unknown, c: Ctx) => {
                this.prepareConstraints(c);
                this.paramsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'running',
                    run: (e, c) => {
                        // Os alvos e as posições no corpo dos cinemáticos (spec 045, T049): os pools existem mesmo sem
                        // nenhum.
                        resources.ensurePool(KinematicTargetSchema);
                        resources.ensurePool(KinematicLocalSchema);
                        // As dobradiças de flexão (spec 045, T071): o solve das arestas as lê; o pool existe mesmo sem
                        // nenhum tecido com flexão.
                        resources.ensurePool(BendingConstraintSchema);
                        // As arestas (a energia do XPBD liga o pool delas; uma cena só de hastes não teria).
                        resources.ensurePool(DistanceConstraint.schema);
                        // As hastes de Cosserat (T072): os segmentos e o rascunho do solver direto.
                        resources.ensurePool(RodSegmentSchema);
                        // Os volumes dos tetraedros (T073).
                        resources.ensurePool(VolumeConstraintSchema);
                        resources.ensurePool(RodScratchSchema, true);
                        constraints.run(e, c);
                        this.selfContact.grid.watchOverflow(c);
                    },
                },
                // O contador de estouro da grade do autocontato (spec 046, R15).
                // E o dos pedaços (T091), na mesma espera.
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
                slotChanged: constraints,
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                // Pool recriado: o pipeline de restrições segue o slot.
                poolReallocated: constraints,
                framePrepare: {
                    to: 'running',
                    run: (_e, c) => {
                        this.collide =
                            (c.bound.slots.collision.resource as CollisionScene).totalCount > 0;
                        // Nada por quadro: os parâmetros só com um evento, ou com outra contagem ou outro teto de passos.
                        const s = c.bound.slots;
                        if (
                            s.bodies.count !== this.seenCount
                            || (s.constraints?.count ?? 0) !== this.seenConstraints
                            || (s.faces?.count ?? 0) !== this.seenFaces
                            || (s.ranges?.count ?? 0) !== this.seenRanges
                            || this.poolCount(BendingConstraintSchema.name) !== this.seenBends
                            || this.poolCount(VolumeConstraintSchema.name) !== this.seenVolumes
                            || (c.bound.slots.time.resource as Time).stepLimit !== this.seenSteps
                        )
                            this.paramsDirty = true;
                        this.writeParams(c);
                    },
                },
            },
        };
    }

    /** O grupo dos solvers de partículas que avançam juntos, subpasso a subpasso (spec 045, T051b). */
    readonly substepGroup = PARTICLE_SUBSTEPS;

    /** Grava as iterações do quadro com a região de parâmetros de cada uma (em sequência; fora do grupo). */
    dispatch(frame: Frame, bound: BoundFlow<XPBDSlots>): void {
        const iterations = this.substepCount(bound);
        if (iterations === 0) return;
        this.recordBegin(frame, bound);
        for (let i = 0; i < iterations; i++) this.recordSubstep(frame, bound, i);
    }

    /** Os subpassos do quadro (0 sem partículas ou sem passo). */
    substepCount(bound: BoundFlow): number {
        const b = bound as BoundFlow<XPBDSlots>;
        return b.slots.bodies.count === 0 ? 0 : this.iterations(b);
    }

    /** Antes dos subpassos: as partículas de outro bloco passam à âncora do domínio (spec 044). */
    recordBegin(frame: Frame, bound: BoundFlow): void {
        const b = bound as BoundFlow<XPBDSlots>;
        // As restrições dos corpos que entraram, coloridas e ordenadas por cor (uma vez, na mudança de topologia).
        this.coloring.record(frame, b.pipelines);
        // Os pedaços dos corpos que partiram no quadro anterior (o grupo do corpo sem ruptura nova só conta).
        this.pieces.record(frame, b.pipelines);
        const rebase = b.compute(PARTICLE_REBASE.id);
        frame.compute('XPBDFlow.rebase', (pass) => {
            pass.bind.setPipeline(rebase.spec);
            rebase.bindTo(pass.bind);
            pass.dispatch.invocations(b.slots.bodies.count, WORKGROUP_SIZE.value);
        });
        // A velocidade do centro de massa de cada corpo, para o quique da colisão (C23).
        if (this.collide)
            this.momentum.record(frame, b.pipelines, this.firstStep, b.slots.bodies.count);
    }

    /** O subpasso `i`: predição, restrições, autocontato, colisão e velocidade, com a região de parâmetros dele. */
    recordSubstep(frame: Frame, bound: BoundFlow, i: number): void {
        const b = bound as BoundFlow<XPBDSlots>;
        const count = b.slots.bodies.count;
        const predict = b.compute(POSITION_PREDICT.id);
        const velocity = b.compute(POSITION_VELOCITY.id);
        const collide = b.compute(POSITION_COLLIDE.id);
        const prepared = b.pipelines.get(DISTANCE);
        const distance = prepared?.role === 'compute' && prepared.ready ? prepared : undefined;
        const preparedSerial = b.pipelines.get(DISTANCE_SERIAL);
        const serial =
            preparedSerial?.role === 'compute' && preparedSerial.ready ? preparedSerial : undefined;
        const ranges = b.slots.ranges?.count ?? 0;
        const solve = distance !== undefined && (b.slots.constraints?.count ?? 0) > 0 && ranges > 0;
        const preparedRod = b.pipelines.get(ROD);
        const rod = preparedRod?.role === 'compute' && preparedRod.ready ? preparedRod : undefined;
        const preparedShell = b.pipelines.get(SHELL);
        const shell =
            preparedShell?.role === 'compute' && preparedShell.ready ? preparedShell : undefined;
        const offset = [this.params.offset(0)];
        // As fases comuns (predição, colisão) leem os parâmetros do passo, uma região por iteração.
        const step = [this.step.offset(i)];
        frame.compute('XPBDFlow.predict', (pass) => {
            pass.bind.setPipeline(predict.spec);
            predict.bindTo(pass.bind, { draw: step });
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        });
        // As hastes, cada uma inteira pelo solver direto (o estiramento, a flexão e a torção ao longo da cadeia).
        if (this.rods && rod !== undefined && ranges > 0)
            frame.compute('XPBDFlow.rod_solve', (pass) => {
                pass.bind.setPipeline(rod.spec);
                rod.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(ranges, WORKGROUP_SIZE.value);
            });
        // As cascas rígidas, cada uma pelo gradiente conjugado no grupo de trabalho dela (C26).
        if (this.shells && shell !== undefined && ranges > 0)
            frame.compute('XPBDFlow.shell_solve', (pass) => {
                pass.bind.setPipeline(shell.spec);
                shell.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(ranges * BODY_THREADS, BODY_THREADS);
            });
        if (solve) {
            // Um grupo de trabalho por corpo: as cores e as iterações dentro dele (Gauss-Seidel por cor).
            frame.compute('XPBDFlow.distance_solve', (pass) => {
                pass.bind.setPipeline(distance.spec);
                distance.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(ranges * BODY_THREADS, BODY_THREADS);
            });
            if (this.serial && serial !== undefined)
                frame.compute('XPBDFlow.distance_solve_serial', (pass) => {
                    pass.bind.setPipeline(serial.spec);
                    serial.bindTo(pass.bind, { draw: offset });
                    pass.dispatch.workgroups(1);
                });
        }
        // O autocontato (vértice contra triângulo, aresta contra aresta), depois das restrições.
        this.selfContact.record(frame, b.pipelines, step, count);
        if (this.collide)
            frame.compute('XPBDFlow.collide', (pass) => {
                pass.bind.setPipeline(collide.spec);
                collide.bindTo(pass.bind, { draw: step });
                pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
            });
        frame.compute('XPBDFlow.velocity_update', (pass) => {
            pass.bind.setPipeline(velocity.spec);
            velocity.bindTo(pass.bind, { draw: step });
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        });
    }

    private iterations(bound: BoundFlow<XPBDSlots>): number {
        return ((bound.slots.time.resource as Time).steps ?? 0) * this.substeps;
    }

    /**
     * Há restrições avulsas (a cor serial, resolvida uma a uma)? Na mudança do slot de restrições (corpo ou restrição entrou
     * ou saiu), não por quadro; as cores dos corpos estão nas faixas deles.
     */
    private countSerial(): void {
        let serial = false;
        let rods = false;
        let shells = false;
        // Os corpos não têm schema de classe (não estão no índice por nome): os registros da cena, só nesta mudança.
        for (const record of this.world.allRecords())
            for (const r of record.resources) {
                if (r instanceof DistanceConstraint) serial = true;
                if (r instanceof SoftBody && r.segmentCount > 0) rods = true;
                if (r instanceof SoftBody && r.shell) shells = true;
            }
        this.serial = serial;
        this.rods = rods;
        this.shells = shells;
    }

    /** O pipeline de restrições existe enquanto o pool de restrições existe (o slot fornece o pool e o bitset dele). */
    private prepareConstraints(ctx: Ctx): void {
        this.countSerial();
        const s = ctx.bound.slots;
        // As hastes: as faixas, os segmentos e o rascunho.
        if (s.ranges === undefined || s.segments === undefined || s.rodScratch === undefined)
            ctx.release(ROD);
        else ctx.prepare(this.rodSolve);
        // As cascas: as faixas, as arestas, as dobradiças e o rascunho.
        if (
            s.ranges === undefined
            || s.constraints === undefined
            || s.bends === undefined
            || s.rodScratch === undefined
        )
            ctx.release(SHELL);
        else ctx.prepare(this.shellSolve);
        // As arestas, as dobradiças e os volumes num despacho: os três pools ligados.
        if (s.constraints === undefined || s.bends === undefined || s.volumes === undefined) {
            ctx.release(DISTANCE);
            ctx.release(DISTANCE_SERIAL);
            return;
        }
        ctx.prepare(this.distance);
        ctx.prepare(this.distanceSerial);
    }

    /** Os slots do pool `name` (0 sem ele). */
    private poolCount(name: string): number {
        return this.resources.poolCount(name);
    }

    /** Solta a escuta do barramento. */
    override dispose(): void {
        this.stopListening();
    }

    /**
     * Uma região de `SimParams` por iteração que um quadro pode ter (o teto de passos do relógio), escritas quando um
     * evento marca: a duração do substep e o tempo dos campos saem do relógio da cena nos kernels (`step_clock.wgsl`), e
     * cada região leva só a iteração dela. O buffer cresce aqui, fora da gravação.
     */
    private writeParams(ctx: Ctx): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const bound = ctx.bound;
        this.seenSteps = (bound.slots.time.resource as Time).stepLimit;
        const iterations = this.seenSteps * this.substeps;
        const accel = (
            bound.slots.gravity?.resource as GravityField | undefined
        )?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        const count = bound.slots.bodies.count;
        const constraintCount = bound.slots.constraints?.count ?? 0;
        this.seenCount = count;
        this.seenConstraints = constraintCount;
        const anchor = ParticlePhysics.of(this.world).anchor;
        this.rebase.write(count, anchor);
        this.step.write(iterations, {
            gravity: accel,
            substeps: this.substeps,
            anchor,
            count,
            radius: SoftBody.CONTACT_RADIUS,
            fieldDensity: 0,
        });
        // O que as restrições leem não muda de uma iteração para a outra: uma região só.
        this.params.write(0, {
            substeps: this.substeps,
            constraint_count: constraintCount,
            constraint_iterations: this.solverIters,
        });
        this.params.flush(1);
        const faces = bound.slots.faces?.count ?? 0;
        this.seenFaces = faces;
        const ranges = bound.slots.ranges?.count ?? 0;
        this.seenRanges = ranges;
        this.seenBends = this.poolCount(BendingConstraintSchema.name);
        this.seenVolumes = this.poolCount(VolumeConstraintSchema.name);
        // Os pedaços dos corpos que partem (spec 045, T091).
        this.pieces.prepare(
            ctx,
            BodyPieces.breakableIn(this.world, bound.slots.bodies),
            count,
            ranges,
        );
        this.coloring.prepare(
            ctx,
            [constraintCount, this.seenBends, this.seenVolumes],
            count,
            ranges,
        );
        this.selfContact.prepare(ctx, faces, count, softFaceEdges(this.world, 'XPBD'), iterations);
        this.momentum.prepare(ctx);
        this.firstStep = [this.step.offset(0)];
    }
}
