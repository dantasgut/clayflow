import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { NONE, WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { Transform } from '../scene/Transform';
import type { Frame } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { FlowWork, type WorkContext } from '../../scene/flows/FlowWork';
import { ExtensionPipelines, type PipelineVariant } from '../../scene/flows/ExtensionPipelines';
import { Flow } from '../../scene/flows/Flow';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    TransitionContext,
} from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import {
    slot,
    type EntitiesSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { SubstepCoupler } from '../../scene/flows/Substeps';
import { bindPoints } from '../../scene/shaders/bindPoints';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { Time } from '../../scene/time/Time';
import type { EntityId } from '../../scene/world/EntityId';
import { PerStepUniforms } from '../gpu/compute/PerStepUniforms';
import { EmitFunction } from '../extension/EmitFunction';
import { FluidBody } from '../physics/bodies/FluidBody';
import { MPMFluidSchema } from '../physics/bodies/schemas/MPMFluidSchema';
import { PBFSchema } from '../physics/bodies/schemas/PBFSchema';
import { SPHSchema } from '../physics/bodies/schemas/SPHSchema';
import { PARTICLE_SUBSTEPS } from '../physics/flows/particleSubsteps';
import { LCPSchema } from '../physics/bodies/schemas/LCPSchema';
import { COLLIDER_POOL_KEYS } from '../physics/collision/CollisionScene';
import {
    EmitterParamsSchema,
    ParticleRingSchema,
    ParticleSourceRecordSchema,
} from './EmitterSchemas';
import { particleLifeSchema } from './ParticleLife';
import { ParticleSource } from './ParticleSource';
import {
    emitAdvance,
    emitFluidSpawn,
    emitPoint,
    emitResources as R,
    fluidTargetResources as F,
} from './shaders';
import { sourceBurstRunStep, sourceBurstStep, sourceRebase, type SourceBase } from './sourceClock';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;

/** Slots do estágio da torneira. */
export interface FluidSourceSlots extends SlotMap {
    /** As fontes (`ParticleSource`); o estágio cuida das que fazem nascer num fluido. */
    readonly emitters: EntitiesSlot;
    /** Fontes com `EmitFunction`. */
    readonly functions: EntitiesSlot;
    /** Os anéis (o da reserva de cada fluido alvo). */
    readonly rings: PoolSlot<true>;
    /** O registro de cada fonte (o anel do alvo). */
    readonly sources: PoolSlot<true>;
    /** Relógio da cena. */
    readonly time: SingletonSlot<false>;
    /** O espaço de trabalho: os parâmetros por passo das fontes. */
    readonly work: WorkSlot<FluidSourceWork>;
}

/** Resource de trabalho do `FluidSourceFlow`: os parâmetros por passo das fontes (uma região por fonte e passo). */
class FluidSourceWork extends FlowWork {
    static readonly schema = new StructSchema('FluidSourceWork', {});
}

type Ctx = TransitionContext<FluidSourceSlots>;

/** Estado de uma fonte que faz nascer num fluido. */
interface TapState {
    readonly id: EntityId;
    base: SourceBase | undefined;
    burst: { readonly count: number; readonly step: number } | undefined;
    /** O primeiro passo global em que a fonte rodou (C37); `undefined`: ainda não rodou. */
    firstRun: number | undefined;
    spawnBound: number;
    offsets: { readonly draw: readonly number[] }[];
}

/** Um passe do passo: o pipeline, as regiões dos passos e as invocações (0: um grupo só). */
interface TapPass {
    readonly pipeline: string;
    readonly offsets: readonly { readonly draw: readonly number[] }[];
    readonly invocations: number;
}

const ADVANCE = 'fluid_source_advance';

/**
 * FluidSourceFlow — a torneira (spec 047, T027): as fontes (`ParticleSource`) cujo alvo é um corpo de fluido com reserva
 * (`FluidBody({ capacity })`) fazem nascer partículas do solver dele, pelo relógio da cena (a mesma conta das outras
 * fontes, `sourceClock.ts`), na reserva, sem sobrescrever água viva. É um acoplador do grupo de subpassos das
 * partículas: em cada rodada dos solvers, antes deles, grava os nascimentos do passo da física que a rodada começa — a
 * partícula nascida entra na vizinhança do fluido no mesmo passo. Fora do grupo (a ordem do quadro não deixa
 * intercalar), grava os nascimentos de todos os passos antes dos solvers.
 */
export class FluidSourceFlow extends Flow<FluidSourceSlots, 'idle'> implements SubstepCoupler {
    readonly type = 'FluidSourceFlow';
    readonly substepGroup = PARTICLE_SUBSTEPS;
    /**
     * As partículas e a vida dos fluidos que a torneira escreve (ligadas pelo estágio); e o que os solvers de partículas
     * leem antes deles — os corpos rígidos depois do solver rígido, os colisores —, para o estágio ficar junto deles na
     * ordem do quadro (o grupo de subpassos só intercala se nada de fora fica entre os membros).
     */
    override readonly directions: readonly FrameAccess[] = [
        // As matrizes de mundo como a composição do quadro as deixa (a rodada da geometria as refaz depois, spec 049).
        use.pool(Transform.worldSchema.name, { after: ['TransformFlow'] }),
    ];
    override readonly uses: readonly FrameAccess[] = [
        ...[SPHSchema, PBFSchema, MPMFluidSchema].flatMap((schema) => [
            // Depois da água de partículas acionada (spec 050), que escreve as partículas antes do grupo.
            use.pool(schema.name, { access: 'readWrite', after: ['WaterCouplingFlow'] }),
            use.pool(particleLifeSchema(schema).name, {
                access: 'readWrite',
                after: ['WaterCouplingFlow'],
            }),
        ]),
        use.pool(LCPSchema.name, { access: 'read', after: ['LCPFlow'] }),
        ...COLLIDER_POOL_KEYS.map((key) => use.pool(key, { access: 'read' })),
    ];
    readonly slots: FluidSourceSlots;
    /** Os registros de todas as formas das funções `emit`. */
    override readonly listens = [emitPoint];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    private readonly states = new Map<EntityId, TapState>();
    private readonly params: PerStepUniforms;
    private readonly spawnPipelines = new ExtensionPipelines<EntityId>();
    private dirty = true;
    private stepsDirty = true;
    private planDirty = true;
    private seenStepDt = -1;
    private seenSteps = -1;
    private advancePrepared = false;
    private readonly stopListening: () => void;
    /** Os passes de um passo (escritos por evento). */
    private plan: TapPass[] = [];
    /** Os passos do quadro e a rodada do grupo de subpassos em que a gravação está. */
    private frameSteps = 0;
    private round = 0;

    constructor(ctx: FlowContext) {
        super();
        const work = new FluidSourceWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.resources = ctx.resources;
        this.slots = {
            emitters: slot.entities({ all: [ParticleSource] }),
            functions: slot.entities({ all: [ParticleSource, EmitFunction] }),
            rings: slot.pool(ParticleRingSchema.name, { optional: true }),
            sources: slot.pool(ParticleSourceRecordSchema.name, { optional: true }),
            time: slot.singleton(Time.schema),
            work: slot.work(() => work),
        };
        this.params = new PerStepUniforms(this.work, {
            id: 'fluid_source_params',
            schema: EmitterParamsSchema,
        });
        this.params.reserve(1);
        // Os parâmetros dos passos voltam a ser escritos pelo envio de uma fonte (o registro dela no pool: `poolWritten`)
        // e pelo do relógio com o passo ou o teto de passos mudados — nada conferido a cada quadro.
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            const r = e.payload.resource;
            if (
                r instanceof Time
                && (r.stepDt !== this.seenStepDt || r.stepLimit !== this.seenSteps)
            )
                this.stepsDirty = true;
        });
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
                this.stepsDirty = true;
                this.planDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: changed,
                slotLost: changed,
                slotChanged: changed,
                entitiesChanged: changed,
                poolWritten: changed,
                poolReallocated: changed,
                bindGroupReplaced: 'ignore',
                pipelinesCompiled: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'pipelinesCompiled' && e.pipeline !== undefined) {
                            this.spawnPipelines.compiled(e.pipeline, c);
                            this.planDirty = true;
                            // A fonte passa a rodar: a rajada cujo passo já passou nasce agora (C37).
                            this.stepsDirty = true;
                        }
                    },
                },
                pipelineRejected: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'pipelineRejected') {
                            this.spawnPipelines.rejected(e.pipeline, c);
                            this.planDirty = true;
                        }
                    },
                },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.sync(c);
                        this.writeSteps(c);
                        this.writePlan();
                        this.frameSteps = (c.bound.slots.time.resource as Time).steps;
                        this.round = 0;
                    },
                },
            },
        };
    }

    /** Fora do grupo de subpassos: os nascimentos de todos os passos do quadro, antes dos solvers. */
    dispatch(frame: Frame, bound: BoundFlow<FluidSourceSlots>): void {
        const steps = this.frameSteps;
        const plan = this.plan;
        frame.compute('FluidSourceFlow.spawn', (pass) => {
            for (let k = 0; k < steps; k++) recordTapStep(pass.bind, pass.dispatch, bound, plan, k);
        });
    }

    /**
     * No grupo de subpassos: na rodada que começa um passo da física (das `slots` do quadro), antes dos solvers, os
     * nascimentos desse passo.
     */
    recordCoupling(frame: Frame, bound: BoundFlow, slots: number): void {
        const r = this.round;
        this.round = r + 1;
        const steps = this.frameSteps;
        const plan = this.plan;
        frame.compute('FluidSourceFlow.spawn', (pass) => {
            const k = Math.floor((r * steps) / slots);
            if (r > 0 && Math.floor(((r - 1) * steps) / slots) === k) return;
            recordTapStep(pass.bind, pass.dispatch, bound as BoundFlow<FluidSourceSlots>, plan, k);
        });
    }

    override dispose(): void {
        this.stopListening();
        this.states.clear();
    }

    /** As fontes com alvo fluido presentes: o estado e o pipeline de nascer de cada uma; o do avanço do anel. */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        const { emitters, functions, rings, sources } = ctx.bound.slots;
        const params = this.params.source();
        const present = new Set<EntityId>();
        for (const entry of emitters.entries) {
            const target = entry.get(ParticleSource).target;
            if (!(target instanceof FluidBody)) continue;
            const id = entry.entityId;
            present.add(id);
            if (!this.states.has(id))
                this.states.set(id, {
                    id,
                    base: undefined,
                    burst: undefined,
                    firstRun: undefined,
                    spawnBound: 0,
                    offsets: [],
                });
            const pool = this.resources.poolBufferSpec(target.particleSchema.name);
            const life = this.resources.poolBufferSpec(
                particleLifeSchema(target.particleSchema).name,
            );
            if (pool === undefined || life === undefined) {
                this.dirty = true;
                continue;
            }
            const fn = functions.entry(id)?.get(EmitFunction);
            const key = fn?.module.name ?? 'shape';
            const next: PipelineVariant = { key, id: `fluid_source:${id}:${key}` };
            for (const { id: pid } of this.spawnPipelines.bindable(id, next))
                ctx.bind(
                    at(pid, [
                        [R.params, params],
                        [F.particles, pool],
                        [F.life, life],
                    ]),
                );
            this.spawnPipelines.select(
                id,
                next,
                ({ id: pid }) =>
                    ctx.prepare({
                        id: pid,
                        role: 'compute',
                        shader:
                            fn === undefined
                                ? emitFluidSpawn
                                : bindPoints(emitFluidSpawn, new Map([[emitPoint, fn.module]])),
                        entryPoints: ['emit_fluid_spawn_main'],
                        ...(fn === undefined ? {} : { verify: true, extensions: [fn] }),
                    }).ready,
            );
        }
        for (const id of [...this.states.keys()]) if (!present.has(id)) this.states.delete(id);
        this.spawnPipelines.retain(ctx, present);
        if (
            !this.advancePrepared
            && present.size > 0
            && rings !== undefined
            && sources !== undefined
        ) {
            this.advancePrepared = true;
            ctx.bind(at(ADVANCE, [[R.params, params]]));
            ctx.prepare({
                id: ADVANCE,
                role: 'compute',
                shader: emitAdvance,
                entryPoints: ['emit_advance_main'],
            });
        }
    }

    /** Quando um evento marca: a base de cada fonte e os parâmetros de todos os passos que um quadro pode ter. */
    private writeSteps(ctx: Ctx): void {
        if (!this.stepsDirty) return;
        this.stepsDirty = false;
        this.planDirty = true;
        const { emitters, functions, time } = ctx.bound.slots;
        const clock = time.resource as Time;
        const stepDt = clock.stepDt;
        const limit = Math.max(1, clock.stepLimit);
        this.seenStepDt = stepDt;
        this.seenSteps = clock.stepLimit;
        const taps = [...this.states.values()];
        if (this.params.reserve(Math.max(1, taps.length * limit))) {
            const params = this.params.source();
            const spawns = taps.flatMap((st) =>
                this.spawnPipelines.bindable(st.id).map((v) => v.id),
            );
            for (const pid of [...spawns, ADVANCE]) ctx.bind(at(pid, [[R.params, params]]));
        }
        taps.forEach((st, n) => {
            const source = emitters.entry(st.id)?.get(ParticleSource);
            if (source === undefined || !(source.target instanceof FluidBody)) return;
            const d = source.data;
            const fluid = source.target;
            const capacity = fluid.reserve;
            const shape = d.shape?.gpu() ?? { kind: 0, a: [0, 0, 0], b: [0, 0, 0], s: [0, 0] };
            const fn = functions.entry(st.id)?.get(EmitFunction);
            const record =
                fn === undefined ? undefined : this.resources.poolSlotOf(fn.record.name, st.id);
            const sourceSlot = this.resources.poolSlotOf(ParticleSourceRecordSchema.name, st.id);
            // A fonte roda a partir deste passo: o registro dela no pool e os programas de nascer e de avançar prontos.
            const spawn = this.spawnPipelines.active(st.id)?.id;
            if (
                st.firstRun === undefined
                && sourceSlot !== undefined
                && spawn !== undefined
                && ctx.bound.pipelines.get(spawn)?.ready === true
                && ctx.bound.pipelines.get(ADVANCE)?.ready === true
            )
                st.firstRun = clock.data.stepCount;
            // A rajada no passo dela; se ele passou antes de a fonte rodar, no primeiro passo em que ela roda (C37).
            const burst =
                d.burst === undefined
                    ? undefined
                    : {
                          count: d.burst.count,
                          step: sourceBurstRunStep(
                              sourceBurstStep(d.burst.at, stepDt),
                              st.firstRun,
                          ),
                      };
            const base = sourceRebase(
                st.base,
                clock.data.stepCount,
                d.rate * stepDt,
                capacity,
                st.base === undefined ? undefined : st.burst,
            );
            st.base = base;
            st.burst = burst;
            const pending =
                burst !== undefined && burst.step >= clock.data.stepCount ? burst.count : 0;
            st.spawnBound =
                base.whole === 0 && base.fraction === 0 && pending === 0
                    ? 0
                    : Math.min(capacity, base.whole + 1 + pending);
            if (sourceSlot === undefined) {
                st.spawnBound = 0;
                st.base = undefined;
                this.stepsDirty = true;
                return;
            }
            const schema = fluid.particleSchema;
            const vec4At = (field: string): number =>
                schema.fields.has(field) ? schema.offsetOf(field) / 16 : NONE.value;
            for (let k = 0; k < limit; k++)
                this.params.write(n * limit + k, {
                    source_slot: sourceSlot,
                    rate_whole: base.whole,
                    base_emitted: base.emitted,
                    capacity,
                    step: k,
                    rate_fraction: base.fraction,
                    seed: d.seed >>> 0,
                    record_slot: record ?? 0,
                    lifetime: d.lifetime,
                    shape_kind: shape.kind,
                    base_step: base.step,
                    base_acc: base.acc,
                    transform_slot:
                        this.resources.poolSlotOf(Transform.worldSchema.name, st.id) ?? NONE.value,
                    shape_a: [...shape.a, 0],
                    shape_b: [...shape.b, 0],
                    shape_s: [...shape.s, 0, 0],
                    shape_c: [...(shape.c ?? [0, 0, 0]), 0],
                    burst_count: burst?.count ?? 0,
                    burst_step: burst?.step ?? NONE.value,
                    event_ring: NONE.value,
                    fluid_stride: schema.stride / 16,
                    fluid_pos: vec4At('pos'),
                    fluid_vel: vec4At('vel'),
                    fluid_pos_old: vec4At('posOld'),
                    fluid_block: vec4At('block'),
                });
        });
        this.params.flush(Math.max(1, taps.length * limit));
        taps.forEach((st, n) => {
            st.offsets = Array.from({ length: limit }, (_, k) => ({
                draw: [this.params.offset(n * limit + k)],
            }));
        });
    }

    /** Os passes de um passo (escritos por evento): por fonte, o nascer (o pipeline ativo dela) e o avanço do anel. */
    private writePlan(): void {
        if (!this.planDirty) return;
        this.planDirty = false;
        const plan: TapPass[] = [];
        for (const st of this.states.values()) {
            const spawn = this.spawnPipelines.active(st.id)?.id;
            if (st.spawnBound === 0 || spawn === undefined) continue;
            plan.push({ pipeline: spawn, offsets: st.offsets, invocations: st.spawnBound });
            plan.push({ pipeline: ADVANCE, offsets: st.offsets, invocations: 0 });
        }
        this.plan = plan;
    }
}

/**
 * Grava os passes do passo `k` (dentro da gravação de um passe: gravar comandos é gerenciamento): o nascer e o avanço
 * do anel de cada fonte, com o pipeline pronto.
 */
function recordTapStep(
    bind: Parameters<Parameters<Frame['compute']>[1]>[0]['bind'],
    dispatch: Parameters<Parameters<Frame['compute']>[1]>[0]['dispatch'],
    bound: BoundFlow<FluidSourceSlots>,
    plan: readonly TapPass[],
    k: number,
): void {
    for (const p of plan) {
        const x = bound.pipelines.get(p.pipeline);
        if (x?.role !== 'compute' || !x.ready) continue;
        bind.setPipeline(x.spec);
        x.bindTo(bind, p.offsets[k]!);
        if (p.invocations === 0) dispatch.workgroups(1);
        else dispatch.invocations(p.invocations, WORKGROUP_SIZE);
    }
}

/** Fontes privadas de um pipeline (chave `{ pipeline, resource }`). */
function at(
    pid: string,
    sources: readonly (readonly [WgslResource, BindingSource])[],
): Map<BindingKey, BindingSource> {
    return new Map(sources.map(([resource, source]) => [{ pipeline: pid, resource }, source]));
}
