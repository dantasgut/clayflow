import { sourceOfDescriptor } from '../../scene/consumers/strategies/sourceOfDescriptor';
import { SurfaceCollider } from '../physics/colliders/SurfaceCollider';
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
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../scene/flows/slots';
import { bindPoints } from '../../scene/shaders/bindPoints';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { Time } from '../../scene/time/Time';
import type { EntityId } from '../../scene/world/EntityId';
import { PerStepUniforms } from '../gpu/compute/PerStepUniforms';
import { EmitFunction } from '../extension/EmitFunction';
import { PointCloudGeometry } from '../geometry/PointCloudGeometry';
import { GravityField } from '../physics/forcefields/GravityField';
import { LCPSchema } from '../physics/bodies/schemas/LCPSchema';
import { Collider } from '../physics/colliders/Collider';
import { COLLIDER_POOL_KEYS, ColliderSet } from '../physics/colliders/ColliderSet';
import { ComputeParticleEmitter } from './ComputeParticleEmitter';
import { EmitterParamsSchema } from './EmitterSchemas';
import { emitCollide, emitPoint, emitResources as R, emitSpawn, emitUpdate } from './shaders';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;

/** Slots do estágio dos emissores. */
export interface EmitterSlots extends SlotMap {
    /** Emissores com a nuvem de pontos onde as partículas são desenhadas (o estágio escreve os vértices). */
    readonly emitters: EntitiesSlot;
    /** Emissores com `EmitFunction` (registros nos pools das formas, spec 031). */
    readonly functions: EntitiesSlot;
    /** Gravidade uniforme (opcional; padrão −9,81 em y). */
    readonly gravity: SingletonSlot<true>;
    /** Relógio da cena. */
    readonly time: SingletonSlot<false>;
    /** Pools dos colliders e dos corpos donos (spec 010: as partículas colidem com os colliders). */
    readonly colliderPools: PoolsSlot;
    /** Entidades com collider. */
    readonly colliders: EntitiesSlot;
    /** O espaço de trabalho do estágio: os parâmetros por passo de cada emissor e os colliders (spec 039). */
    readonly work: WorkSlot<EmitterWork>;
}

/**
 * Resource de trabalho do `EmitterFlow` (spec 039). Os parâmetros por passo de cada emissor são uma parte dele (um
 * uniforme por região por emissor: regiões não cabem em pool, e o número delas é o dos passos do quadro), tirada quando
 * o emissor sai.
 */
class EmitterWork extends FlowWork {
    static readonly schema = new StructSchema('EmitterWork', {});
}

type Ctx = TransitionContext<EmitterSlots>;

/**
 * A base de um emissor (escrita por evento; `emit_clock.wgsl`): onde ele estava no passo global `step` — o anel, o total
 * emitido e a fração acumulada da taxa (em 2⁻³²) — e a taxa por passo em ponto fixo com que segue dali.
 */
interface EmitterBase {
    readonly step: number;
    readonly head: number;
    readonly emitted: number;
    readonly acc: number;
    readonly whole: number;
    readonly fraction: number;
    readonly capacity: number;
}

/** Estado de um emissor: parâmetros por passo, a base e os pipelines fixos (a criação fica em `spawnPipelines`). */
interface EmitterState {
    readonly id: EntityId;
    readonly params: PerStepUniforms;
    /** A base escrita nos parâmetros (`undefined`: ainda por escrever). */
    base: EmitterBase | undefined;
    /** Invocações do passe de criação de um passo: o teto das partículas que um passo cria. */
    spawnBound: number;
    /** O que o emissor pedia quando os parâmetros foram escritos (o motor não avisa a mudança do dado dele). */
    seenRate: number;
    seenLifetime: number;
    seenSeed: number;
    seenCapacity: number;
    seenShape: unknown;
    readonly updateId: string;
    /** Pipeline da colisão com os colliders (spec 010). */
    readonly collideId: string;
}

/**
 * EmitterFlow — partículas de `ComputeParticleEmitter` inteiras na GPU (spec 009). A cada passo da física: o kernel de
 * criação conta as partículas do passo pelo relógio da cena (`rate × stepDt` acumulado em ponto fixo desde a base do
 * emissor, `emit_clock.wgsl` — a mesma sequência em qualquer taxa de quadros; a CPU não guarda estado de simulação);
 * `emit_spawn` cria cada uma no anel pela função `emit_fn` (a forma do emissor, ou a `EmitFunction` da
 * entidade); `emit_update` envelhece, integra gravidade e campos (ponto `field`) e escreve os vértices da
 * `PointCloudGeometry` da entidade (a morta vai para longe). A função nova (ou `setCode`) vale quando o pipeline de
 * criação compila; rejeitada, segue a anterior.
 */
export class EmitterFlow extends Flow<EmitterSlots, 'idle'> {
    readonly type = 'EmitterFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        use.resource(ComputeParticleEmitter, 'particles', {
            access: 'readWrite',
            scope: 'entities',
        }),
    ];
    readonly slots: EmitterSlots;
    /** Os registros de todas as formas das funções `emit` (spec 031, R8). */
    override readonly listens = [emitPoint];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    private readonly states = new Map<EntityId, EmitterState>();
    /** Pipeline de criação de cada emissor (pela forma ou pela `EmitFunction`), ativo ao compilar. */
    private readonly spawnPipelines = new ExtensionPipelines<EntityId>();
    private dirty = true;
    /**
     * Os parâmetros dos passos esperam ser escritos: só um evento os marca (os emissores e os slots, a gravidade
     * enviada) — e o que o motor não avisa, visto por comparação (o dado de cada emissor, o passo e o teto de passos do
     * relógio).
     */
    private stepsDirty = true;
    private seenStepDt = -1;
    private seenSteps = -1;
    private readonly stopListening: () => void;
    private readonly colliderSet: ColliderSet;
    /** Colliders na cena no quadro: grava a colisão depois de cada passo (spec 010). */
    private collide = false;

    constructor(ctx: FlowContext) {
        super();
        const work = new EmitterWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            emitters: slot.entities({
                all: [ComputeParticleEmitter, PointCloudGeometry],
                owns: [[PointCloudGeometry, 'vertices']],
            }),
            functions: slot.entities({ all: [ComputeParticleEmitter, EmitFunction] }),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            time: slot.singleton(Time.schema),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS, LCPSchema.name], { access: 'read' }),
            colliders: slot.entities({ all: [Collider] }),
            work: slot.work(() => work),
        };
        this.resources = ctx.resources;
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof GravityField) this.stepsDirty = true;
        });
        this.colliderSet = new ColliderSet(this.work, ctx.world, {
            discriminator: 'emit_colliders',
        });
        const changed = {
            to: 'idle' as const,
            run: (e: { type: string; poolKey?: string }): void => {
                this.dirty = true;
                this.stepsDirty = true;
                this.colliderSet.markDirty();
                if (e.type === 'poolReallocated' && e.poolKey !== undefined)
                    this.colliderSet.onPoolReallocated(e.poolKey);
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
                        if (e.type === 'pipelinesCompiled' && e.pipeline !== undefined)
                            this.spawnPipelines.compiled(e.pipeline, c);
                    },
                },
                pipelineRejected: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'pipelineRejected')
                            this.spawnPipelines.rejected(e.pipeline, c);
                    },
                },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        if (this.colliderSet.refresh()) c.bind(this.colliderSet.sources());
                        this.collide = this.colliderSet.totalCount > 0;
                        this.sync(c);
                        this.watchSteps(c);
                        this.writeSteps(c);
                        // A marca diz a verdade (spec 043: ela gira a série dos pontos): escritos só no quadro com passo e
                        // com o pipeline da atualização pronto.
                        const steps = (c.bound.slots.time.resource as Time).steps;
                        for (const e of c.bound.slots.emitters.entries) {
                            const update = this.states.get(e.entityId)?.updateId;
                            const ready =
                                update !== undefined
                                && c.bound.pipelines.get(update)?.ready === true;
                            c.produced(e.get(PointCloudGeometry), 'vertices', steps > 0 && ready);
                        }
                    },
                },
            },
        };
    }

    /** Por passo do quadro e por emissor: criação (o kernel sabe quantas nascem no passo) e atualização. */
    dispatch(frame: Frame, bound: BoundFlow<EmitterSlots>): void {
        const steps = (bound.slots.time.resource as Time).steps;
        for (const st of this.states.values()) {
            const update = bound.pipelines.get(st.updateId);
            if (update?.role !== 'compute' || !update.ready) continue;
            const spawnId = this.spawnPipelines.active(st.id)?.id;
            const spawn = spawnId === undefined ? undefined : bound.pipelines.get(spawnId);
            const capacity = this.capacityOf(bound, st.id);
            for (let k = 0; k < steps; k++) {
                const offsets = { draw: [st.params.offset(k)] };
                if (st.spawnBound > 0 && spawn?.role === 'compute' && spawn.ready) {
                    frame.compute('EmitterFlow.spawn', (pass) => {
                        pass.bind.setPipeline(spawn.spec);
                        spawn.bindTo(pass.bind, offsets);
                        pass.dispatch.invocations(st.spawnBound, WORKGROUP_SIZE);
                    });
                }
                frame.compute('EmitterFlow.update', (pass) => {
                    pass.bind.setPipeline(update.spec);
                    update.bindTo(pass.bind, offsets);
                    pass.dispatch.invocations(capacity, WORKGROUP_SIZE);
                });
                const collide = this.collide ? bound.pipelines.get(st.collideId) : undefined;
                if (collide?.role === 'compute' && collide.ready)
                    frame.compute('EmitterFlow.collide', (pass) => {
                        pass.bind.setPipeline(collide.spec);
                        collide.bindTo(pass.bind, offsets);
                        pass.dispatch.invocations(capacity, WORKGROUP_SIZE);
                    });
            }
        }
    }

    /** Esquece os emissores (os objetos de GPU são do `EmitterWork`; a C2 os libera com ele). */
    override dispose(): void {
        this.stopListening();
        this.states.clear();
    }

    /**
     * Emissores presentes: estado e pipelines dos que entraram (atualização; criação pela forma ou pela função),
     * liberação dos que saíram, função nova ou trocada preparada para valer ao compilar.
     */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        const { emitters, functions } = ctx.bound.slots;
        const present = new Set<EntityId>();
        for (const entry of emitters.entries) {
            const id = entry.entityId;
            present.add(id);
            const emitter = entry.get(ComputeParticleEmitter);
            const particles = this.resources.bufferOf(emitter, 'particles');
            const geometry = entry.get(PointCloudGeometry);
            // Os pontos pela série (spec 043): a fatia atual, que o bind group acompanha.
            const vertices = sourceOfDescriptor(this.resources, geometry, 'vertices');
            if (particles?.subkind !== 'storage' || vertices === undefined) continue;
            let st = this.states.get(id);
            if (st === undefined) {
                st = {
                    id,
                    params: new PerStepUniforms(this.work, {
                        id: `emitter_params:${id}`,
                        schema: EmitterParamsSchema,
                    }),
                    base: undefined,
                    spawnBound: 0,
                    seenRate: Number.NaN,
                    seenLifetime: Number.NaN,
                    seenSeed: -1,
                    seenCapacity: -1,
                    seenShape: undefined,
                    updateId: `emit_update:${id}`,
                    collideId: `emit_collide:${id}`,
                };
                st.params.reserve(1);
                this.states.set(id, st);
            }
            const params = st.params.source();
            // Bindings privados antes da preparação (a C2 resolve as fontes ao preparar).
            ctx.bind(
                at(st.updateId, [
                    [R.params, params],
                    [R.particles, particles],
                    [R.vertices, vertices],
                ]),
            );
            ctx.prepare({
                id: st.updateId,
                role: 'compute',
                shader: emitUpdate,
                entryPoints: ['emit_update_main'],
            });
            ctx.bind(
                at(st.collideId, [
                    [R.params, params],
                    [R.particles, particles],
                    [R.vertices, vertices],
                ]),
            );
            ctx.prepare({
                id: st.collideId,
                role: 'compute',
                shader: emitCollide,
                entryPoints: ['emit_collide_main'],
            });
            const fn = functions.entry(id)?.get(EmitFunction);
            const key = fn?.module.name ?? 'shape';
            const next: PipelineVariant = { key, id: `emit_spawn:${id}:${key}` };
            for (const { id: pid } of this.spawnPipelines.bindable(id, next)) {
                ctx.bind(
                    at(pid, [
                        [R.params, params],
                        [R.particles, particles],
                    ]),
                );
            }
            this.spawnPipelines.select(
                id,
                next,
                ({ id: spawnId }) =>
                    ctx.prepare({
                        id: spawnId,
                        role: 'compute',
                        shader:
                            fn === undefined
                                ? emitSpawn
                                : bindPoints(emitSpawn, new Map([[emitPoint, fn.module]])),
                        entryPoints: ['emit_spawn_main'],
                        ...(fn === undefined ? {} : { verify: true, extensions: [fn] }),
                    }).ready,
            );
        }
        for (const [id, st] of [...this.states]) {
            if (present.has(id)) continue;
            for (const pid of [st.updateId, st.collideId]) ctx.release(pid);
            // Os parâmetros do emissor saem do trabalho (a C2 libera o buffer).
            this.work.work.drop(st.params);
            this.states.delete(id);
        }
        this.spawnPipelines.retain(ctx, present);
    }

    /** O teto de passos de física por quadro do relógio (um, com passo variável). */
    private stepLimit(clock: Time): number {
        return clock.fixedDt === undefined ? 1 : clock.maxStepsPerFrame;
    }

    /** O que o motor não avisa, por comparação: o dado de cada emissor, o passo e o teto de passos do relógio. */
    private watchSteps(ctx: Ctx): void {
        const { emitters, time } = ctx.bound.slots;
        const clock = time.resource as Time;
        if (clock.stepDt !== this.seenStepDt || this.stepLimit(clock) !== this.seenSteps)
            this.stepsDirty = true;
        for (const st of this.states.values()) {
            const d = emitters.entry(st.id)?.get(ComputeParticleEmitter).data;
            if (d === undefined) continue;
            if (
                d.rate !== st.seenRate
                || d.lifetime !== st.seenLifetime
                || d.seed !== st.seenSeed
                || d.maxParticles !== st.seenCapacity
                || d.shape !== st.seenShape
            )
                this.stepsDirty = true;
        }
    }

    /**
     * A base de um emissor no passo global `step`: a anterior levada até ele com a taxa que valia (a mesma conta do
     * kernel, `emit_clock.wgsl`, em inteiros), com a taxa por passo nova em ponto fixo.
     */
    private rebase(
        previous: EmitterBase | undefined,
        step: number,
        ratePerStep: number,
        capacity: number,
    ): EmitterBase {
        // A fração para cima (com a folga do erro da precisão dupla): uma taxa por passo racional (200 / 60) soma o
        // inteiro exato no passo certo, e o total emitido é o da taxa vezes o tempo.
        const scaled = Math.ceil((ratePerStep - Math.floor(ratePerStep)) * 2 ** 32 - 1e-6);
        const carry = scaled >= 2 ** 32 ? 1 : 0;
        const whole = Math.min(Math.floor(ratePerStep) + carry, 0xffff_ffff);
        const fraction = carry === 1 ? 0 : Math.max(0, scaled);
        if (previous === undefined)
            return { step, head: 0, emitted: 0, acc: 0, whole, fraction, capacity };
        const m = BigInt((step - previous.step) >>> 0);
        const acc = m * BigInt(previous.fraction) + BigInt(previous.acc);
        const saturated = previous.whole >= previous.capacity;
        const total = saturated
            ? m * BigInt(previous.capacity)
            : m * BigInt(previous.whole) + (acc >> 32n);
        return {
            step,
            // O anel de outra capacidade recomeça do início.
            head:
                capacity !== previous.capacity
                    ? 0
                    : saturated
                      ? previous.head
                      : Number((BigInt(previous.head) + total) % BigInt(previous.capacity)),
            emitted: Number((BigInt(previous.emitted) + total) & 0xffff_ffffn),
            acc: saturated ? previous.acc : Number(acc & 0xffff_ffffn),
            whole,
            fraction,
            capacity,
        };
    }

    /**
     * Quando um evento marca: a base de cada emissor no passo global de agora e os parâmetros de todos os passos que um
     * quadro pode ter (o teto de passos do relógio). A contagem das partículas de cada passo, o anel e o tempo saem do
     * relógio da cena no kernel; cada região leva só o passo dela.
     */
    private writeSteps(ctx: Ctx): void {
        if (!this.stepsDirty) return;
        this.stepsDirty = false;
        const { emitters, functions, gravity, time } = ctx.bound.slots;
        const clock = time.resource as Time;
        const stepDt = clock.stepDt;
        const steps = this.stepLimit(clock);
        this.seenStepDt = stepDt;
        this.seenSteps = steps;
        const g = (gravity?.resource as GravityField | undefined)?.uniformAcceleration() ?? [
            0, -9.81, 0, 0,
        ];
        for (const st of this.states.values()) {
            const entry = emitters.entry(st.id);
            if (entry === undefined) continue;
            const emitter = entry.get(ComputeParticleEmitter);
            const d = emitter.data;
            const capacity = d.maxParticles;
            const shape = d.shape?.gpu() ?? { kind: 0, a: [0, 0, 0], b: [0, 0, 0], s: [0, 0] };
            const fn = functions.entry(st.id)?.get(EmitFunction);
            const record =
                fn === undefined ? undefined : this.resources.poolSlotOf(fn.record.name, st.id);
            const hasFn = record !== undefined;
            st.seenRate = d.rate;
            st.seenLifetime = d.lifetime;
            st.seenSeed = d.seed;
            st.seenCapacity = capacity;
            st.seenShape = d.shape;
            if (st.params.reserve(Math.max(1, steps))) {
                const params = st.params.source();
                const spawns = this.spawnPipelines.bindable(st.id).map((v) => v.id);
                for (const pid of [...spawns, st.updateId, st.collideId])
                    ctx.bind(at(pid, [[R.params, params]]));
            }
            const base = this.rebase(st.base, clock.data.stepCount, d.rate * stepDt, capacity);
            st.base = base;
            // O teto do que um passo cria: a parte inteira da taxa por passo mais um (a fração), até a capacidade.
            st.spawnBound =
                base.whole === 0 && base.fraction === 0 ? 0 : Math.min(capacity, base.whole + 1);
            for (let k = 0; k < steps; k++) {
                st.params.write(k, {
                    base_head: base.head,
                    rate_whole: base.whole,
                    base_emitted: base.emitted,
                    capacity,
                    step: k,
                    rate_fraction: base.fraction,
                    seed: d.seed >>> 0,
                    record_slot: hasFn ? record : 0,
                    gravity: [g[0] ?? 0, g[1] ?? -9.81, g[2] ?? 0],
                    lifetime: d.lifetime,
                    shape_kind: shape.kind,
                    base_step: base.step,
                    base_acc: base.acc,
                    // A matriz de mundo da entidade (spec 044): as partículas nascem por ela.
                    transform_slot:
                        this.resources.poolSlotOf(Transform.worldSchema.name, st.id) ?? NONE.value,
                    shape_a: [...shape.a, 0],
                    shape_b: [...shape.b, 0],
                    shape_s: [...shape.s, 0, 0],
                });
            }
            st.params.flush(steps);
        }
    }

    private capacityOf(bound: BoundFlow<EmitterSlots>, id: EntityId): number {
        return bound.slots.emitters.entry(id)?.get(ComputeParticleEmitter).data.maxParticles ?? 0;
    }
}

/** Fontes privadas de um pipeline (chave `{ pipeline, resource }`). */
function at(
    pid: string,
    sources: readonly (readonly [WgslResource, BindingSource])[],
): Map<BindingKey, BindingSource> {
    return new Map(sources.map(([resource, source]) => [{ pipeline: pid, resource }, source]));
}
