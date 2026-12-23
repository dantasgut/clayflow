import { SurfaceCollider } from '../physics/colliders/SurfaceCollider';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { NONE, WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { Transform } from '../scene/Transform';
import { BLOCK_SIZE } from '../../scene/descriptors/blockPosition';
import type { World } from '../../scene/world/World';
import type { Frame } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { FlowWork, type WorkContext, type WorkPart } from '../../scene/flows/FlowWork';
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
    type BoundEntities,
    type EntitiesSlot,
    type PoolSlot,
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
import { GravityField } from '../physics/forcefields/GravityField';
import { LCPSchema } from '../physics/bodies/schemas/LCPSchema';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../physics/collision/CollisionScene';
import {
    EffectParticleSchema,
    EffectStepSchema,
    EmitterParamsSchema,
    MeshEmitParamsSchema,
    ParticleEventSchema,
    ParticleRingSchema,
    ParticleSourceRecordSchema,
} from './EmitterSchemas';
import { EventEmitterShape } from './shapes/EventEmitterShape';
import { sourceBurstRunStep, sourceBurstStep, sourceRebase, type SourceBase } from './sourceClock';
import { ParticleEmitterShape } from './shapes/ParticleEmitterShape';
import { FluidExitEmitterShape } from './shapes/FluidExitEmitterShape';
import { MeshEmitterShape } from './shapes/MeshEmitterShape';
import { VolumeEmitterShape } from './shapes/VolumeEmitterShape';
import { FogVolume } from '../media/FogVolume';
import { splitPosition } from '../../scene/descriptors/blockPosition';
import { MeshGeometry } from '../geometry/MeshGeometry';
import { MeshVertexSchema } from '../geometry/MeshVertexSchema';
import { PrefixSum } from '../gpu/compute/PrefixSum';
import { wordBuffer } from '../gpu/compute/schemas';
import type { StorageBufferSpec } from '../../scene/contracts/gpu';
import { fluidExitSchema, particleLifeSchema } from './ParticleLife';
import { ParticleSource } from './ParticleSource';
import {
    emitCollide,
    emitPoint,
    emitResources as R,
    emitAdvance,
    emitSpawnFor,
    emitMeshPrep,
    emitFromFluidFor,
    fluidOriginResources as O,
    emitMeshSpawnFor,
    emitVolumeSpawnFor,
    volumeSourceResources,
    meshResources as M,
    emitUpdateFor,
    densityFieldPoint,
    densityWalkFor,
    updatePoint,
} from './shaders';
import { ParticleSystem } from './ParticleSystem';
import { FluidBody } from '../physics/bodies/FluidBody';
import { SPHSchema } from '../physics/bodies/schemas/SPHSchema';
import { PBFSchema } from '../physics/bodies/schemas/PBFSchema';
import { MPMFluidSchema } from '../physics/bodies/schemas/MPMFluidSchema';
import { UpdateFunction } from './UpdateFunction';
import { DensityFieldFunction } from './sampling/DensityFieldFunction';
import type { ParticleAttributeLayout } from './ParticleAttributes';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;

/** Os vetores da forma de uma fonte de volume (`emit_volume.wgsl`); vazio nas outras formas. */
function volumeShapeParams(shape: unknown): Record<string, number[]> {
    if (!(shape instanceof VolumeEmitterShape)) return {};
    const d = shape.volume.data;
    const local = [0, 0, 0, 0];
    const block = [0, 0, 0, 0];
    splitPosition(d.center, local, block);
    return {
        shape_a: [local[0]!, local[1]!, local[2]!, d.gridWords],
        shape_b: [d.extent[0]!, d.extent[1]!, d.extent[2]!, 1 / shape.density],
        shape_c: [d.gridSize[0]!, d.gridSize[1]!, d.gridSize[2]!, 0],
        shape_s: [block[0]!, block[1]!, block[2]!, 0],
    };
}

/** Slots do estágio das partículas de efeito. */
export interface EmitterSlots extends SlotMap {
    /** As fontes de partículas (`ParticleSource`; o emissor é uma fonte com o sistema implícito). */
    readonly emitters: EntitiesSlot;
    /** Fontes com `EmitFunction` (registros nos pools das formas, spec 031). */
    readonly functions: EntitiesSlot;
    /** Os sistemas (`ParticleSystem`; os das partículas de efeito: os outros têm estágio próprio). */
    readonly systems: EntitiesSlot;
    /** Sistemas com `UpdateFunction` (spec 047, T019). */
    readonly updates: EntitiesSlot;
    /** Os sistemas com um campo de densidade para amostrar (spec 047, T102). */
    readonly fields: EntitiesSlot;
    /** O pool das partículas de efeito (os sistemas: `ParticleSystem`), com o conjunto de vivos. */
    readonly particles: PoolSlot<true>;
    /** A vida de cada partícula (spec 047; o pool paralelo `ParticleLife`). */
    readonly life: PoolSlot<true>;
    /** O anel de cada sistema (`ParticleRing`). */
    readonly rings: PoolSlot<true>;
    /** O registro de cada fonte (`ParticleSourceRecord`: o anel do sistema alvo). */
    readonly sources: PoolSlot<true>;
    /** Gravidade uniforme (opcional; padrão −9,81 em y). */
    readonly gravity: SingletonSlot<true>;
    /** Relógio da cena. */
    readonly time: SingletonSlot<false>;
    /** Pools dos colliders e dos corpos donos (spec 010: as partículas colidem com os colliders). */
    readonly colliderPools: PoolsSlot;
    /** Entidades com collider. */
    readonly collision: SingletonSlot<false>;
    /** O espaço de trabalho do estágio: os parâmetros por passo das fontes e das partículas (spec 039). */
    readonly work: WorkSlot<EmitterWork>;
}

/**
 * Resource de trabalho do `EmitterFlow` (spec 039): os parâmetros por passo de cada fonte (uma região por fonte e passo)
 * e os das partículas (uma região por passo).
 */
class EmitterWork extends FlowWork {
    static readonly schema = new StructSchema('EmitterWork', {});
}

type Ctx = TransitionContext<EmitterSlots>;

/** Estado de uma fonte: a base e o teto do passe de criação (a criação fica em `spawnPipelines`). */
interface SourceState {
    readonly id: EntityId;
    /** A base escrita nos parâmetros (`undefined`: ainda por escrever). */
    base: SourceBase | undefined;
    /** Invocações do passe de criação de um passo: o teto das partículas que um passo cria. */
    spawnBound: number;
    /** A malha da fonte (spec 047, T023), ou `undefined`. */
    mesh: MeshState | undefined;
    /** O pipeline do subemissor (spec 047, T024) e as partículas da faixa de origem (as invocações dele). */
    sub: string | undefined;
    subCount: number;
    /** A rajada escrita nos parâmetros (o passo global dela), para a base seguinte contá-la quando a passar. */
    burst: { readonly count: number; readonly step: number } | undefined;
    /** O primeiro passo global em que a fonte rodou (C37); `undefined`: ainda não rodou. */
    firstRun: number | undefined;
    /** Os deslocamentos da região de cada passo nos parâmetros das fontes (escritos com eles). */
    offsets: { readonly draw: readonly number[] }[];
    /** O que a fonte pedia quando os parâmetros foram escritos (o motor não avisa a mudança do dado dela). */
    seenRate: number;
    seenLifetime: number;
    seenSeed: number;
    seenShape: unknown;
    seenBurst: unknown;
}

/** Estado de um sistema: a faixa dele no pool, o layout dos atributos e os deslocamentos das regiões do passo dele. */
interface SystemState {
    readonly id: EntityId;
    readonly layout: ParticleAttributeLayout;
    /** A faixa no pool das partículas (`undefined` antes da alocação). */
    range: { readonly first: number; readonly count: number } | undefined;
    /** Os deslocamentos da região de cada passo nos parâmetros das partículas (escritos com eles). */
    offsets: { readonly draw: readonly number[] }[];
    /** O pipeline que soma à cabeça do anel as partículas que outro sistema passou a este (só nos que recebem). */
    handoff: string | undefined;
    /** O sistema grava eventos de colisão (o passe que zera a metade do passo). */
    readonly events: boolean;
}

/**
 * A malha de uma fonte (spec 047, T023): a tabela de áreas no trabalho do estágio (as áreas, os pesos, a tabela
 * acumulada e o total), a soma de prefixos, os parâmetros da preparação, os pipelines dela e se ela espera ser refeita.
 */
interface MeshState {
    readonly geometry: MeshGeometry;
    readonly tris: number;
    readonly part: WorkPart;
    readonly scan: PrefixSum;
    readonly params: PerStepUniforms;
    /** Os buffers da tabela no trabalho (resolvidos a cada sincronização: a alocação vem depois da declaração). */
    areas: StorageBufferSpec;
    weights: StorageBufferSpec;
    cumulative: StorageBufferSpec;
    meta: StorageBufferSpec;
    readonly own: (name: string) => string;
    readonly ids: readonly [string, string, string];
    pending: boolean;
}

/** Um passe de um passo: o pipeline, as regiões dos passos, as invocações (0: um grupo só) e se é a colisão. */
interface PassPlan {
    readonly label: string;
    readonly pipeline: string;
    readonly offsets: readonly { readonly draw: readonly number[] }[];
    readonly invocations: number;
    readonly collide: boolean;
}

const COLLIDE = 'emit_collide';
/** Os estágios que escrevem os fluidos antes das fontes com origem num fluido (spec 047, C33). */
const FLUID_WRITERS = ['SPHFlow', 'PBFFlow', 'MPMFlow', 'ParticleContactFlow', 'FluidFieldFlow'];
const EVENTS_RESET = 'emit_events_reset';
const ADVANCE = 'emit_advance';

/**
 * EmitterFlow — o estágio das partículas de efeito (spec 009; spec 047, R4): os sistemas (`ParticleSystem`) são corpos
 * de partículas num pool só (`EffectParticle`), com a vida e o anel de cada um na GPU. A cada passo da física: cada
 * fonte (`ParticleSource`) conta as partículas do passo pelo relógio da cena (`rate × stepDt` acumulado em ponto fixo
 * desde a base dela, `emit_clock.wgsl` — a mesma sequência em qualquer taxa de quadros; a CPU não guarda estado de
 * simulação) e as cria no anel do sistema alvo pela função `emit_fn` (a forma da fonte, ou a `EmitFunction` da
 * entidade), e a cabeça do anel avança; depois um despacho sobre o pool inteiro envelhece, mata as que passam da
 * duração e integra gravidade e campos (ponto `field`), e outro colide com os colliders. A função nova (ou `setCode`)
 * vale quando o pipeline de criação compila; rejeitada, segue a anterior.
 */
export class EmitterFlow extends Flow<EmitterSlots, 'idle'> {
    readonly type = 'EmitterFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly directions: readonly FrameAccess[] = [
        // As matrizes de mundo como a composição do quadro as deixa (a rodada da geometria as refaz depois, spec 049).
        use.pool(Transform.worldSchema.name, { after: ['TransformFlow'] }),
    ];
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        // As malhas das fontes de malha (spec 047, T023): os vértices e os índices.
        use.resource(MeshGeometry, 'vertices'),
        use.resource(MeshGeometry, 'indices'),
        // A grade do volume das fontes de volume (spec 047, T051): a do quadro anterior (quem a escreve — o depósito
        // das partículas — vem depois deste estágio).
        use.resource(FogVolume, 'grid', { previous: true }),
        // As fontes com origem num fluido (spec 047, C33): as partículas, a vida e as saídas dele, lidas depois de quem
        // as escreve (os solvers, o contato entre partículas, o campo dos fluidos).
        ...[SPHSchema, PBFSchema, MPMFluidSchema].flatMap((schema) =>
            [schema.name, particleLifeSchema(schema).name, fluidExitSchema(schema).name].map(
                (key) => use.pool(key, { access: 'read', after: FLUID_WRITERS }),
            ),
        ),
    ];
    readonly slots: EmitterSlots;
    /** Os registros de todas as formas das funções `emit` e `particle_update` (spec 031, R8). */
    override readonly listens = [emitPoint, updatePoint];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    /** O mundo: a entidade do sistema que recebe quem sai da região de outro. */
    private readonly world: World;
    /** As fontes, na ordem em que entraram (a ordem dos passes de criação de cada passo). */
    private readonly states = new Map<EntityId, SourceState>();
    /** Os parâmetros por passo das fontes: a região `fonte × passos + passo`. */
    private readonly params: PerStepUniforms;
    /** Os parâmetros por passo das partículas. */
    private readonly steps: PerStepUniforms;
    /** Os deslocamentos da região de cada passo nos parâmetros das partículas (escritos com eles). */
    private stepOffsets: { readonly draw: readonly number[] }[] = [];
    /** Pipeline de criação de cada fonte (pela forma ou pela `EmitFunction`), ativo ao compilar. */
    private readonly spawnPipelines = new ExtensionPipelines<EntityId>();
    /** Os sistemas, na ordem em que entraram (a ordem dos passes do passo de cada passo). */
    private readonly systems = new Map<EntityId, SystemState>();
    /** Pipeline do passo de cada sistema (pelo layout dos atributos e pela `UpdateFunction`), ativo ao compilar. */
    private readonly updatePipelines = new ExtensionPipelines<EntityId>();
    /** O caminhante de cada sistema que amostra um campo de densidade (pelo layout e pela função do campo). */
    private readonly walkPipelines = new ExtensionPipelines<EntityId>();
    private dirty = true;
    /**
     * Os parâmetros dos passos esperam ser escritos: só um evento os marca (as fontes e os slots, a gravidade enviada)
     * — e o que o motor não avisa, visto por comparação (o dado de cada fonte, o passo e o teto de passos do relógio).
     */
    private stepsDirty = true;
    private seenStepDt = -1;
    private seenSteps = -1;
    /** As partículas do pool quando os parâmetros das partículas foram escritos. */
    private seenCount = -1;
    /** Os pipelines do pool foram preparados (o pool existe: há sistemas na cena). */
    private poolPrepared = false;
    /** O pipeline do avanço do anel foi preparado. */
    private advancePrepared = false;
    private readonly stopListening: () => void;
    /** Colliders na cena no quadro: grava a colisão depois de cada passo (spec 010). */
    private collide = false;
    /** Alguma malha de fonte espera a tabela de áreas (spec 047, T023): gravada antes dos passos. */
    private meshDirty = false;
    /** Os passes de um passo (`writePlan`), e se esperam ser refeitos. */
    private plan: PassPlan[] = [];
    private planDirty = true;

    constructor(ctx: FlowContext) {
        super();
        const work = new EmitterWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            emitters: slot.entities({ all: [ParticleSource] }),
            functions: slot.entities({ all: [ParticleSource, EmitFunction] }),
            systems: slot.entities({ all: [ParticleSystem] }),
            updates: slot.entities({ all: [ParticleSystem, UpdateFunction] }),
            fields: slot.entities({ all: [ParticleSystem, DensityFieldFunction] }),
            particles: slot.pool(EffectParticleSchema.name, { optional: true }),
            life: slot.pool(particleLifeSchema(EffectParticleSchema).name, { optional: true }),
            // Os anéis de todos os sistemas: as secundárias escrevem os delas antes (este estágio lê as geometrias, e elas
            // escrevem a nuvem de pontos delas), e a torneira, os da reserva dos fluidos (antes dos solvers).
            rings: slot.pool(ParticleRingSchema.name, {
                optional: true,
                access: 'readWrite',
                after: ['DiffuseFlow', 'FluidSourceFlow'],
            }),
            sources: slot.pool(ParticleSourceRecordSchema.name, { optional: true }),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            time: slot.singleton(Time.schema),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS, LCPSchema.name], { access: 'read' }),
            collision: slot.singleton(CollisionScene.schema),
            work: slot.work(() => work),
        };
        this.resources = ctx.resources;
        this.world = ctx.world;
        this.params = new PerStepUniforms(this.work, {
            id: 'emitter_params',
            schema: EmitterParamsSchema,
        });
        this.params.reserve(1);
        this.steps = new PerStepUniforms(this.work, {
            id: 'effect_steps',
            schema: EffectStepSchema,
        });
        this.steps.reserve(1);
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            const r = e.payload.resource;
            if (r instanceof GravityField) this.stepsDirty = true;
            // O volume de uma fonte de volume mudou (de lugar, de grade): os parâmetros e a ligação dela.
            if (r instanceof FogVolume) {
                this.stepsDirty = true;
                this.dirty = true;
            }
            // A malha de uma fonte mudou: a tabela de áreas é refeita (spec 047, T023).
            if (r instanceof MeshGeometry)
                for (const st of this.states.values())
                    if (st.mesh?.geometry === r) {
                        st.mesh.pending = true;
                        this.meshDirty = true;
                    }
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
                            this.updatePipelines.compiled(e.pipeline, c);
                            this.walkPipelines.compiled(e.pipeline, c);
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
                            this.updatePipelines.rejected(e.pipeline, c);
                            this.walkPipelines.rejected(e.pipeline, c);
                            this.planDirty = true;
                        }
                    },
                },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.collide =
                            (c.bound.slots.collision.resource as CollisionScene).totalCount > 0;
                        this.sync(c);
                        this.watchSteps(c);
                        this.writeSteps(c);
                        this.writePlan(c);
                    },
                },
            },
        };
    }

    /**
     * Por passo do quadro: a criação de cada fonte (o kernel sabe quantas nascem no passo) e o avanço do anel dela; o
     * passo das partículas e a colisão, sobre o pool inteiro.
     */
    dispatch(frame: Frame, bound: BoundFlow<EmitterSlots>): void {
        if (this.meshDirty) this.recordMeshPrep(frame, bound);
        const steps = (bound.slots.time.resource as Time).steps;
        for (let k = 0; k < steps; k++) {
            for (const p of this.plan) {
                if (p.collide && !this.collide) continue;
                const x = bound.pipelines.get(p.pipeline);
                if (x?.role !== 'compute' || !x.ready) continue;
                const offsets = p.offsets[k]!;
                frame.compute(p.label, (pass) => {
                    pass.bind.setPipeline(x.spec);
                    x.bindTo(pass.bind, offsets);
                    if (p.invocations === 0) pass.dispatch.workgroups(1);
                    else pass.dispatch.invocations(p.invocations, WORKGROUP_SIZE);
                });
            }
        }
    }

    /**
     * Os passes de um passo, na ordem (escritos quando um evento marca o estágio): por fonte, o nascer e o avanço do anel
     * (o pipeline ativo dela); por sistema, o passo sobre a faixa dele; a colisão sobre o pool inteiro.
     */
    private writePlan(ctx: Ctx): void {
        if (!this.planDirty) return;
        this.planDirty = false;
        const pool = ctx.bound.slots.particles?.count ?? 0;
        const plan: PassPlan[] = [];
        // A metade dos eventos que cada sistema escreve neste passo, zerada antes de tudo (spec 047, T025).
        for (const sys of this.systems.values()) {
            if (!sys.events) continue;
            plan.push({
                label: 'EmitterFlow.events',
                pipeline: EVENTS_RESET,
                offsets: sys.offsets,
                invocations: 0,
                collide: false,
            });
        }
        for (const st of this.states.values()) {
            const spawn = this.spawnPipelines.active(st.id)?.id;
            if (st.spawnBound === 0 || spawn === undefined) continue;
            plan.push({
                label: 'EmitterFlow.spawn',
                pipeline: spawn,
                offsets: st.offsets,
                invocations: st.spawnBound,
                collide: false,
            });
            plan.push({
                label: 'EmitterFlow.advance',
                pipeline: ADVANCE,
                offsets: st.offsets,
                invocations: 0,
                collide: false,
            });
        }
        // Os subemissores depois de todos os nascimentos do passo (eles tomam o lugar pela passagem, depois da cabeça).
        for (const st of this.states.values()) {
            if (st.sub === undefined || st.subCount === 0) continue;
            plan.push({
                label: 'EmitterFlow.sub',
                pipeline: st.sub,
                offsets: st.offsets,
                invocations: st.subCount,
                collide: false,
            });
        }
        for (const sys of this.systems.values()) {
            const update = this.updatePipelines.active(sys.id)?.id;
            if (update === undefined || sys.range === undefined) continue;
            plan.push({
                label: 'EmitterFlow.update',
                pipeline: update,
                offsets: sys.offsets,
                invocations: sys.range.count,
                collide: false,
            });
        }
        // Os caminhantes dos sistemas que amostram um campo de densidade, depois do passo comum (T102).
        for (const sys of this.systems.values()) {
            const walk = this.walkPipelines.active(sys.id)?.id;
            if (walk === undefined || sys.range === undefined) continue;
            plan.push({
                label: 'EmitterFlow.walk',
                pipeline: walk,
                offsets: sys.offsets,
                invocations: sys.range.count,
                collide: false,
            });
        }
        for (const sys of this.systems.values()) {
            if (sys.handoff === undefined) continue;
            plan.push({
                label: 'EmitterFlow.handoff',
                pipeline: sys.handoff,
                offsets: sys.offsets,
                invocations: 0,
                collide: false,
            });
        }
        plan.push({
            label: 'EmitterFlow.collide',
            pipeline: COLLIDE,
            offsets: this.stepOffsets,
            invocations: pool,
            collide: true,
        });
        this.plan = plan;
    }

    /** Esquece as fontes (os objetos de GPU são do `EmitterWork`; a C2 os libera com ele). */
    override dispose(): void {
        this.stopListening();
        this.states.clear();
    }

    /**
     * Os pipelines do pool (o passo, a colisão e o avanço do anel), preparados quando o pool existe; o estado das fontes
     * que entraram e o pipeline de criação de cada uma (pela forma ou pela função), a função nova ou trocada preparada
     * para valer ao compilar; as que saíram, esquecidas.
     */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        const { emitters, functions, particles, systems, updates, fields } = ctx.bound.slots;
        const params = this.params.source();
        // O pool dos eventos (spec 047, T025): garantido (vazio sem sistema que os tenha) e ligado aos programas que o
        // usam — o nascer, o avanço do anel, a colisão e a limpeza; religado quando cresce (`poolReallocated`).
        this.resources.ensurePool(ParticleEventSchema);
        const events = this.resources.poolBufferSpec(ParticleEventSchema.name);
        if (events === undefined) {
            this.dirty = true;
            return;
        }
        if (particles !== undefined && !this.poolPrepared) {
            this.poolPrepared = true;
            const step = this.steps.source();
            ctx.bind(
                at(EVENTS_RESET, [
                    [R.step, step],
                    [R.events, events],
                ]),
            );
            ctx.prepare({
                id: EVENTS_RESET,
                role: 'compute',
                shader: emitCollide,
                entryPoints: ['emit_events_reset_main'],
            });
            ctx.bind(
                at(COLLIDE, [
                    [R.step, step],
                    [R.events, events],
                ]),
            );
            ctx.prepare({
                id: COLLIDE,
                role: 'compute',
                shader: emitCollide,
                entryPoints: ['emit_collide_main'],
            });
        }
        // O avanço do anel: sem o pool das partículas (serve também à reserva dos fluidos; spec 047, T027).
        if (
            !this.advancePrepared
            && emitters.entries.length > 0
            && ctx.bound.slots.rings !== undefined
            && ctx.bound.slots.sources !== undefined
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
        // Os eventos nos programas fixos, religados a cada vez (o pool pode ter crescido).
        if (this.poolPrepared)
            for (const pid of [COLLIDE, EVENTS_RESET]) ctx.bind(at(pid, [[R.events, events]]));
        const present = new Set<EntityId>();
        for (const entry of emitters.entries) {
            // A torneira (a fonte com alvo fluido) é do `FluidSourceFlow` (spec 047, T027).
            if (entry.get(ParticleSource).target instanceof FluidBody) continue;
            const id = entry.entityId;
            present.add(id);
            if (!this.states.has(id))
                this.states.set(id, {
                    id,
                    base: undefined,
                    spawnBound: 0,
                    mesh: undefined,
                    sub: undefined,
                    subCount: 0,
                    burst: undefined,
                    firstRun: undefined,
                    offsets: [],
                    seenRate: Number.NaN,
                    seenLifetime: Number.NaN,
                    seenSeed: -1,
                    seenShape: undefined,
                    seenBurst: undefined,
                });
            const fn = functions.entry(id)?.get(EmitFunction);
            // O programa pela função e pelo layout dos atributos do sistema alvo (spec 047, T018).
            const layout = (entry.get(ParticleSource).target as ParticleSystem).attributes;
            this.syncSub(
                ctx,
                this.states.get(id)!,
                entry.get(ParticleSource),
                layout,
                params,
                events,
            );
            // A malha (spec 047, T023): o nascer pela malha, com a tabela de áreas dela.
            const shape = entry.get(ParticleSource).data.shape;
            const mesh = this.syncMesh(ctx, this.states.get(id)!, shape);
            // O volume (spec 047, T051): o nascer pela densidade da grade dele (a fonte espera a grade na cena).
            const grid =
                shape instanceof VolumeEmitterShape
                    ? this.resources.bufferOf(shape.volume, 'grid')
                    : undefined;
            if (shape instanceof VolumeEmitterShape && grid === undefined) {
                this.dirty = true;
                continue;
            }
            const host =
                grid !== undefined
                    ? emitVolumeSpawnFor(layout)
                    : mesh === undefined
                      ? emitSpawnFor(layout)
                      : emitMeshSpawnFor(layout);
            const kind = grid !== undefined ? 'volume:' : mesh === undefined ? '' : 'mesh:';
            const key = `${layout.hash}:${kind}${fn?.module.name ?? 'shape'}`;
            const next: PipelineVariant = { key, id: `emit_spawn:${id}:${key}` };
            for (const { id: pid } of this.spawnPipelines.bindable(id, next))
                ctx.bind(
                    at(pid, [
                        [R.params, params],
                        [R.events, events],
                        ...(mesh === undefined ? [] : this.meshSources(mesh)),
                        ...(grid === undefined
                            ? []
                            : [[volumeSourceResources.grid, grid as BindingSource] as const]),
                    ]),
                );
            this.spawnPipelines.select(
                id,
                next,
                ({ id: spawnId }) =>
                    ctx.prepare({
                        id: spawnId,
                        role: 'compute',
                        shader:
                            fn === undefined
                                ? host
                                : bindPoints(host, new Map([[emitPoint, fn.module]])),
                        entryPoints: [
                            grid !== undefined
                                ? 'emit_volume_spawn_main'
                                : mesh === undefined
                                  ? 'emit_spawn_main'
                                  : 'emit_mesh_spawn_main',
                        ],
                        ...(fn === undefined ? {} : { verify: true, extensions: [fn] }),
                    }).ready,
            );
        }
        for (const id of [...this.states.keys()]) if (!present.has(id)) this.states.delete(id);
        this.spawnPipelines.retain(ctx, present);
        this.syncSystems(ctx, systems, updates, fields);
    }

    /** Os buffers da malha que o nascer pela malha liga (spec 047, T023). */
    private meshSources(mesh: MeshState): [WgslResource, BindingSource][] {
        const vertices = this.resources.bufferOf(mesh.geometry, 'vertices');
        const indices = this.resources.bufferOf(mesh.geometry, 'indices');
        if (vertices === undefined || indices === undefined) return [];
        return [
            [M.vertices, vertices as BindingSource],
            [M.indices, indices as BindingSource],
            [M.cumulative, mesh.cumulative],
            [M.meta, mesh.meta],
        ];
    }

    /**
     * A malha de uma fonte (spec 047, T023): o estado (os buffers da tabela de áreas no trabalho, a soma de prefixos, os
     * parâmetros e os pipelines da preparação), criado quando a forma passa a ser uma malha e solto quando deixa de ser;
     * a preparação espera ser gravada (`meshDirty`). `undefined` sem malha ou sem os buffers dela na cena ainda.
     */
    private syncMesh(ctx: Ctx, st: SourceState, shape: unknown): MeshState | undefined {
        const geometry = shape instanceof MeshEmitterShape ? shape.geometry : undefined;
        if (st.mesh !== undefined && st.mesh.geometry !== geometry) {
            for (const pid of st.mesh.ids) ctx.release(pid);
            st.mesh.scan.destroy();
            this.work.work.drop(st.mesh.scan);
            this.work.work.drop(st.mesh.params);
            this.work.work.drop(st.mesh.part);
            st.mesh = undefined;
        }
        if (geometry === undefined) return undefined;
        const vertices = this.resources.bufferOf(geometry, 'vertices');
        const indices = this.resources.bufferOf(geometry, 'indices');
        if (vertices === undefined || indices === undefined) {
            this.dirty = true;
            return undefined;
        }
        if (st.mesh === undefined) {
            const tris = Math.floor(geometry.indexCount / 3);
            const own = (name: string): string => `emit_mesh_${name}:${st.id}`;
            const part: WorkPart = {
                descriptors: () => [
                    wordBuffer(own('areas'), tris * 4),
                    wordBuffer(own('weights'), tris * 4),
                    wordBuffer(own('cumulative'), tris * 4),
                    wordBuffer(own('meta'), 16),
                ],
            };
            this.work.work.use(part);
            const params = new PerStepUniforms(this.work, {
                id: own('params'),
                schema: MeshEmitParamsSchema,
            });
            params.reserve(1);
            params.write(0, {
                tris,
                index_u16: geometry.data.indices instanceof Uint16Array ? 1 : 0,
                stride: MeshVertexSchema.stride / 4,
                // O peso do maior: a soma de todos cabe em 2³¹.
                unit: Math.floor(2 ** 31 / tris),
            });
            params.flush(1);
            const scan = new PrefixSum(this.work, { discriminator: own('scan'), capacity: tris });
            st.mesh = {
                geometry,
                tris,
                part,
                scan,
                params,
                areas: undefined as unknown as StorageBufferSpec,
                weights: undefined as unknown as StorageBufferSpec,
                cumulative: undefined as unknown as StorageBufferSpec,
                meta: undefined as unknown as StorageBufferSpec,
                own,
                ids: [own('area'), own('weight'), own('total')],
                pending: true,
            };
            this.meshDirty = true;
        }
        const m = st.mesh;
        const buffers = (['areas', 'weights', 'cumulative', 'meta'] as const).map((name) =>
            this.resources.bufferOf(this.work.work, m.own(name)),
        );
        if (buffers.some((b) => b?.subkind !== 'storage')) {
            this.dirty = true;
            return undefined;
        }
        const [areas, weights, cumulative, meta] = buffers as StorageBufferSpec[];
        m.areas = areas!;
        m.weights = weights!;
        m.cumulative = cumulative!;
        m.meta = meta!;
        m.scan.prepare(m.cumulative, 1);
        const sources: [WgslResource, BindingSource][] = [
            [M.params, m.params.source()],
            [M.vertices, vertices as BindingSource],
            [M.indices, indices as BindingSource],
            [M.areas, m.areas],
            [M.weights, m.weights],
            [M.cumulative, m.cumulative],
            [M.metaWrite, m.meta],
        ];
        m.ids.forEach((pid, n) => {
            ctx.bind(at(pid, sources));
            ctx.prepare({
                id: pid,
                role: 'compute',
                shader: emitMeshPrep,
                entryPoints: [
                    ['emit_mesh_area_main', 'emit_mesh_weight_main', 'emit_mesh_total_main'][n]!,
                ],
            });
        });
        return m;
    }

    /**
     * A tabela de áreas das malhas que esperam (spec 047, T023; gravada só quando uma fonte de malha entra ou a malha
     * muda): o máximo zerado, as áreas e a maior, os pesos, a soma de prefixos e o total. A que ainda compila espera o
     * quadro seguinte.
     */
    private recordMeshPrep(frame: Frame, bound: BoundFlow<EmitterSlots>): void {
        let waiting = false;
        for (const st of this.states.values()) {
            const m = st.mesh;
            if (!m?.pending) continue;
            const [area, weight, total] = m.ids.map((pid) => bound.pipelines.get(pid));
            if (
                area?.role !== 'compute'
                || weight?.role !== 'compute'
                || total?.role !== 'compute'
                || !area.ready
                || !weight.ready
                || !total.ready
                || !m.scan.ready
            ) {
                waiting = true;
                continue;
            }
            // Os parâmetros da preparação: a região da malha (deslocamento dinâmico).
            const offsets = { stage: [m.params.offset(0)] };
            frame.clear(m.meta);
            for (const [k, label] of [
                [area, 'EmitterFlow.meshArea'],
                [weight, 'EmitterFlow.meshWeight'],
            ] as const)
                frame.compute(label, (pass) => {
                    pass.bind.setPipeline(k.spec);
                    k.bindTo(pass.bind, offsets);
                    pass.dispatch.invocations(m.tris, WORKGROUP_SIZE);
                });
            m.scan.record(frame, { src: m.weights, dst: m.cumulative, count: m.tris });
            frame.compute('EmitterFlow.meshTotal', (pass) => {
                pass.bind.setPipeline(total.spec);
                total.bindTo(pass.bind, offsets);
                pass.dispatch.workgroups(1);
            });
            m.pending = false;
        }
        this.meshDirty = waiting;
    }

    /**
     * O pipeline do subemissor de uma fonte (spec 047, T024): preparado quando a forma dela é `ParticleEmitterShape`
     * (pelo layout do alvo), solto quando deixa de ser.
     */
    private syncSub(
        ctx: Ctx,
        st: SourceState,
        source: ParticleSource,
        layout: ParticleAttributeLayout,
        params: BindingSource,
        events: BindingSource,
    ): void {
        const shape = source.data.shape;
        // A origem num fluido (spec 047, C33): o subemissor sobre as vivas do fluido, ou a saída das gotas.
        const fluid = fluidOriginOf(shape);
        const kind =
            shape instanceof FluidExitEmitterShape
                ? 'exit'
                : fluid !== undefined
                  ? 'fsub'
                  : shape instanceof ParticleEmitterShape
                    ? 'sub'
                    : undefined;
        const want = kind === undefined ? undefined : `emit_${kind}:${st.id}:${layout.hash}`;
        const sources: [WgslResource, BindingSource][] = [
            [R.params, params],
            [R.events, events],
            ...(fluid === undefined ? [] : this.fluidOriginSources(fluid)),
        ];
        if (st.sub === want) {
            if (want !== undefined) ctx.bind(at(want, sources));
            return;
        }
        if (st.sub !== undefined) ctx.release(st.sub);
        st.sub = want;
        if (want === undefined) return;
        ctx.bind(at(want, sources));
        ctx.prepare({
            id: want,
            role: 'compute',
            shader: kind === 'sub' ? emitSpawnFor(layout) : emitFromFluidFor(layout),
            entryPoints: [
                kind === 'sub'
                    ? 'emit_sub_main'
                    : kind === 'fsub'
                      ? 'emit_fluid_sub_main'
                      : 'emit_fluid_exit_main',
            ],
        });
    }

    /** Os parâmetros da origem num fluido (spec 047, C33): o layout do pool dele, a herança e o espalhamento. */
    private fluidOriginParams(shape: unknown): Record<string, number> {
        const fluid = fluidOriginOf(shape);
        if (fluid === undefined) return {};
        const schema = fluid.particleSchema;
        const vec4At = (field: string): number =>
            schema.fields.has(field) ? schema.offsetOf(field) / 16 : NONE.value;
        const exit = shape instanceof FluidExitEmitterShape ? shape : undefined;
        const sub = shape instanceof ParticleEmitterShape ? shape : undefined;
        return {
            fluid_stride: schema.stride / 16,
            fluid_pos: vec4At('pos'),
            fluid_vel: vec4At('vel'),
            fluid_pos_old: vec4At('posOld'),
            fluid_block: vec4At('block'),
            per_event: exit?.perExit ?? 0,
            event_inherit: exit?.inherit ?? sub?.inherit ?? 0,
            event_spread: exit?.spread ?? sub?.spread ?? 0,
        };
    }

    /** O pool do fluido de origem, a vida e as saídas dele (spec 047, C33). */
    private fluidOriginSources(fluid: FluidBody): [WgslResource, BindingSource][] {
        const schema = fluid.particleSchema;
        const pool = this.resources.poolBufferSpec(schema.name);
        const life = this.resources.poolBufferSpec(particleLifeSchema(schema).name);
        const exits = this.resources.poolBufferSpec(fluidExitSchema(schema).name);
        if (pool === undefined || life === undefined || exits === undefined) {
            this.dirty = true;
            return [];
        }
        return [
            [O.particles, pool],
            [O.life, life],
            [O.exits, exits],
        ];
    }

    /**
     * Os sistemas das partículas de efeito presentes: o estado e o pipeline do passo de cada um (pelo layout dos
     * atributos e pela `UpdateFunction`; a função nova ou trocada vale ao compilar, rejeitada segue a anterior).
     */
    private syncSystems(
        ctx: Ctx,
        systems: BoundEntities,
        updates: BoundEntities,
        fields: BoundEntities,
    ): void {
        const present = new Set<EntityId>();
        const walking = new Set<EntityId>();
        const step = this.steps.source();
        for (const entry of systems.entries) {
            const system = entry.get(ParticleSystem);
            if (system.particleSchema !== EffectParticleSchema) continue;
            const id = entry.entityId;
            present.add(id);
            if (!this.systems.has(id))
                this.systems.set(id, {
                    id,
                    layout: system.attributes,
                    range: undefined,
                    offsets: [],
                    handoff: undefined,
                    events: system.eventCapacity > 0,
                });
            const fn = updates.entry(id)?.get(UpdateFunction);
            const host = emitUpdateFor(system.attributes);
            const key = `${system.attributes.hash}:${fn?.module.name ?? 'ready'}`;
            const next: PipelineVariant = { key, id: `emit_update:${id}:${key}` };
            for (const { id: pid } of this.updatePipelines.bindable(id, next))
                ctx.bind(at(pid, [[R.step, step]]));
            this.updatePipelines.select(
                id,
                next,
                ({ id: updateId }) =>
                    ctx.prepare({
                        id: updateId,
                        role: 'compute',
                        shader:
                            fn === undefined
                                ? host
                                : bindPoints(host, new Map([[updatePoint, fn.module]])),
                        entryPoints: ['emit_update_main'],
                        ...(fn === undefined ? {} : { verify: true, extensions: [fn] }),
                    }).ready,
            );
            // O caminhante dos sistemas que amostram um campo de densidade (T102): pelo layout e pela função do campo.
            if (system.sample === undefined) continue;
            walking.add(id);
            const field = fields.entry(id)?.get(DensityFieldFunction);
            const walkHost = densityWalkFor(system.attributes);
            const walkKey = `${system.attributes.hash}:${field?.module.name ?? 'ready'}`;
            const walk: PipelineVariant = { key: walkKey, id: `density_walk:${id}:${walkKey}` };
            for (const { id: pid } of this.walkPipelines.bindable(id, walk))
                ctx.bind(at(pid, [[R.step, step]]));
            this.walkPipelines.select(
                id,
                walk,
                ({ id: walkId }) =>
                    ctx.prepare({
                        id: walkId,
                        role: 'compute',
                        shader:
                            field === undefined
                                ? walkHost
                                : bindPoints(
                                      walkHost,
                                      new Map([[densityFieldPoint, field.module]]),
                                  ),
                        entryPoints: ['density_walk_main'],
                        ...(field === undefined ? {} : { verify: true, extensions: [field] }),
                    }).ready,
            );
        }
        this.walkPipelines.retain(ctx, walking);
        // Os que recebem quem sai da região de outro: o passe que soma a passagem à cabeça do anel deles (spec 047, T021).
        const targets = new Set<EntityId>();
        for (const st of this.states.values())
            if (st.sub !== undefined) {
                const target = this.world.entityIdOfResource(
                    ctx.bound.slots.emitters.entry(st.id)!.get(ParticleSource).target,
                );
                if (target !== undefined) targets.add(target);
            }
        for (const entry of systems.entries) {
            const exit = entry.get(ParticleSystem).region?.onExit;
            const target = exit === undefined ? undefined : this.world.entityIdOfResource(exit);
            if (target !== undefined) targets.add(target);
        }
        for (const [id, sys] of this.systems) {
            const wanted = present.has(id) && targets.has(id);
            if (wanted && sys.handoff === undefined) {
                sys.handoff = `emit_handoff:${id}:${sys.layout.hash}`;
                ctx.bind(at(sys.handoff, [[R.step, step]]));
                ctx.prepare({
                    id: sys.handoff,
                    role: 'compute',
                    shader: emitUpdateFor(sys.layout),
                    entryPoints: ['emit_handoff_main'],
                });
            } else if (!wanted && sys.handoff !== undefined) {
                ctx.release(sys.handoff);
                sys.handoff = undefined;
            }
        }
        for (const id of [...this.systems.keys()]) if (!present.has(id)) this.systems.delete(id);
        this.updatePipelines.retain(ctx, present);
    }

    /** O que o motor não avisa, por comparação: o dado de cada fonte, o passo e o teto de passos do relógio. */
    private watchSteps(ctx: Ctx): void {
        const { emitters, time } = ctx.bound.slots;
        const clock = time.resource as Time;
        if (
            clock.stepDt !== this.seenStepDt
            || clock.stepLimit !== this.seenSteps
            || (ctx.bound.slots.particles?.count ?? 0) !== this.seenCount
        )
            this.stepsDirty = true;
        for (const st of this.states.values()) {
            const d = emitters.entry(st.id)?.get(ParticleSource).data;
            if (d === undefined) continue;
            if (
                d.rate !== st.seenRate
                || d.lifetime !== st.seenLifetime
                || d.seed !== st.seenSeed
                || d.shape !== st.seenShape
                || d.burst !== st.seenBurst
            )
                this.stepsDirty = true;
        }
    }

    /** A faixa do sistema de origem do subemissor (spec 047, T024); `src_count` 0 nas outras (ou antes da alocação). */
    private subOf(shape: unknown): { src_first: number; src_count: number } {
        const fluid = fluidOriginOf(shape);
        const from = fluid ?? (shape instanceof ParticleEmitterShape ? shape.from : undefined);
        if (from === undefined) return { src_first: 0, src_count: 0 };
        const origin = this.world.entityIdOfResource(from);
        const pool = fluid === undefined ? EffectParticleSchema.name : fluid.particleSchema.name;
        const range = origin === undefined ? undefined : this.resources.poolRangeOf(pool, origin);
        return { src_first: range?.first ?? 0, src_count: range?.count ?? 0 };
    }

    /** Os parâmetros da fonte de evento (spec 047, T025); `event_ring` `NONE` nas outras (ou sem a origem no pool). */
    private eventOf(shape: unknown): {
        event_ring: number;
        per_event: number;
        event_inherit: number;
        event_spread: number;
    } {
        if (!(shape instanceof EventEmitterShape))
            return { event_ring: NONE.value, per_event: 0, event_inherit: 0, event_spread: 0 };
        const origin = this.world.entityIdOfResource(shape.from);
        const ring =
            origin === undefined
                ? undefined
                : this.resources.poolSlotOf(ParticleRingSchema.name, origin);
        return {
            event_ring: ring ?? NONE.value,
            per_event: shape.perEvent,
            event_inherit: shape.inherit,
            event_spread: shape.spread,
        };
    }

    /**
     * A região do sistema `id` nos parâmetros do passo dele (spec 047, T021): o anel dele, o bloco do centro e os
     * cantos locais a ele (em f64 antes de ir a f32), e o anel de quem recebe quem sai (`NONE`: morre). Sem o anel do
     * sistema ou do que recebe ainda no pool, os parâmetros voltam a ser escritos no quadro seguinte.
     */
    private regionOf(
        id: EntityId,
        system: ParticleSystem | undefined,
    ): {
        ring: number;
        region_block: number[];
        region_min: number[];
        region_max: number[];
        exit_ring: number;
    } {
        const ring = this.resources.poolSlotOf(ParticleRingSchema.name, id);
        if (ring === undefined) this.stepsDirty = true;
        const region = system?.region;
        if (region === undefined)
            return {
                ring: ring ?? 0,
                region_block: [0, 0, 0, 0],
                region_min: [0, 0, 0, 0],
                region_max: [0, 0, 0, 0],
                exit_ring: NONE.value,
            };
        // O bloco do centro da região: os cantos ficam pequenos (exatos) perto dele.
        const block = region.min.map((v, k) => Math.round((v + region.max[k]!) / 2 / BLOCK_SIZE));
        const local = (p: readonly number[]) => p.map((v, k) => v - block[k]! * BLOCK_SIZE);
        let exit: number = NONE.value;
        if (region.onExit !== undefined) {
            const target = this.world.entityIdOfResource(region.onExit);
            const slot =
                target === undefined
                    ? undefined
                    : this.resources.poolSlotOf(ParticleRingSchema.name, target);
            if (slot === undefined) this.stepsDirty = true;
            else exit = slot;
        }
        return {
            ring: ring ?? 0,
            region_block: [...block, 0],
            region_min: [...local(region.min), 1],
            region_max: [...local(region.max), 0],
            exit_ring: exit,
        };
    }

    /**
     * Quando um evento marca: a base de cada fonte no passo global de agora e os parâmetros de todos os passos que um
     * quadro pode ter (o teto de passos do relógio), e os das partículas. A contagem das partículas de cada passo e o
     * tempo saem do relógio da cena no kernel; cada região leva só o passo dela.
     */
    private writeSteps(ctx: Ctx): void {
        if (!this.stepsDirty) return;
        this.stepsDirty = false;
        this.planDirty = true;
        const {
            emitters,
            functions,
            gravity,
            time,
            particles,
            updates,
            fields,
            systems: systemSlot,
        } = ctx.bound.slots;
        const clock = time.resource as Time;
        const stepDt = clock.stepDt;
        const limit = Math.max(1, clock.stepLimit);
        this.seenStepDt = stepDt;
        this.seenSteps = clock.stepLimit;
        this.seenCount = particles?.count ?? 0;
        const g = (gravity?.resource as GravityField | undefined)?.uniformAcceleration() ?? [
            0, -9.81, 0, 0,
        ];
        // As regiões do passo: o bloco 0, a colisão sobre o pool inteiro; o bloco 1 + n, o sistema n.
        const systems = [...this.systems.values()];
        const regions = (1 + systems.length) * limit;
        if (this.steps.reserve(regions)) {
            const step = this.steps.source();
            const passes = systems.flatMap((sys) => [
                ...this.updatePipelines.bindable(sys.id).map((v) => v.id),
                ...this.walkPipelines.bindable(sys.id).map((v) => v.id),
                ...(sys.handoff === undefined ? [] : [sys.handoff]),
            ]);
            for (const pid of [...passes, COLLIDE, EVENTS_RESET])
                ctx.bind(at(pid, [[R.step, step]]));
        }
        const gravityOf: [number, number, number] = [g[0] ?? 0, g[1] ?? -9.81, g[2] ?? 0];
        for (let k = 0; k < limit; k++)
            this.steps.write(k, {
                step: k,
                count: particles?.count ?? 0,
                first: 0,
                record_slot: 0,
                gravity: gravityOf,
                ring: 0,
                region_block: [0, 0, 0, 0],
                region_min: [0, 0, 0, 0],
                region_max: [0, 0, 0, 0],
                exit_ring: NONE.value,
                field_slot: 0,
                walk: [0, 0, 0, 0],
                walk_center: [0, 0, 0, 0],
            });
        systems.forEach((sys, n) => {
            sys.range = this.resources.poolRangeOf(EffectParticleSchema.name, sys.id);
            // O sistema ainda sem faixa no pool: os parâmetros voltam a ser escritos no quadro seguinte.
            if (sys.range === undefined) this.stepsDirty = true;
            const fn = updates.entry(sys.id)?.get(UpdateFunction);
            const record =
                fn === undefined ? undefined : this.resources.poolSlotOf(fn.record.name, sys.id);
            const system = systemSlot.entry(sys.id)?.get(ParticleSystem);
            const region = this.regionOf(sys.id, system);
            // O caminhante (T102): o registro da função do campo e os valores da amostragem do sistema.
            const field = fields.entry(sys.id)?.get(DensityFieldFunction);
            const fieldSlot =
                field === undefined
                    ? undefined
                    : this.resources.poolSlotOf(field.record.name, sys.id);
            const sample = system?.sample;
            for (let k = 0; k < limit; k++)
                this.steps.write((1 + n) * limit + k, {
                    step: k,
                    count: sys.range?.count ?? 0,
                    first: sys.range?.first ?? 0,
                    record_slot: record ?? 0,
                    gravity: gravityOf,
                    ...region,
                    field_slot: fieldSlot ?? 0,
                    walk:
                        sample === undefined
                            ? [0, 0, 0, 0]
                            : [sample.stepSize, sample.steps, sample.phaseColor ? 1 : 0, 0],
                    walk_center: [...(sample?.center ?? [0, 0, 0]), 0],
                });
            sys.offsets = Array.from({ length: limit }, (_, k) => ({
                draw: [this.steps.offset((1 + n) * limit + k)],
            }));
        });
        this.steps.flush(regions);
        this.stepOffsets = Array.from({ length: limit }, (_, k) => ({
            draw: [this.steps.offset(k)],
        }));
        const sources = [...this.states.values()];
        if (this.params.reserve(Math.max(1, sources.length * limit))) {
            const params = this.params.source();
            const spawns = sources.flatMap((st) =>
                this.spawnPipelines.bindable(st.id).map((v) => v.id),
            );
            const subs = sources.flatMap((st) => (st.sub === undefined ? [] : [st.sub]));
            for (const pid of [...spawns, ...subs, ADVANCE])
                ctx.bind(at(pid, [[R.params, params]]));
        }
        sources.forEach((st, n) => {
            const entry = emitters.entry(st.id);
            if (entry === undefined) return;
            const source = entry.get(ParticleSource);
            const d = source.data;
            // A torneira é do `FluidSourceFlow`: aqui só os sistemas.
            if (source.target instanceof FluidBody) return;
            const capacity = source.target.count;
            const shape = d.shape?.gpu() ?? { kind: 0, a: [0, 0, 0], b: [0, 0, 0], s: [0, 0] };
            const fn = functions.entry(st.id)?.get(EmitFunction);
            const record =
                fn === undefined ? undefined : this.resources.poolSlotOf(fn.record.name, st.id);
            st.seenRate = d.rate;
            st.seenLifetime = d.lifetime;
            st.seenSeed = d.seed;
            st.seenShape = d.shape;
            st.seenBurst = d.burst;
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
            // A rajada no passo da física em que o tempo simulado chega a `at` (o fim do passo); se ele passou antes de
            // a fonte rodar, no primeiro passo em que ela roda (C37).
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
            st.burst = burst;
            st.base = base;
            // O teto do que um passo cria: a parte inteira da taxa por passo mais um (a fração), até a capacidade.
            const pending =
                burst !== undefined && burst.step >= clock.data.stepCount ? burst.count : 0;
            st.spawnBound =
                base.whole === 0 && base.fraction === 0 && pending === 0
                    ? 0
                    : Math.min(capacity, base.whole + 1 + pending);
            // O subemissor (spec 047, T024): a faixa da origem; o nascer comum não roda.
            const sub = this.subOf(d.shape);
            st.subCount = sub.src_count;
            if (
                d.shape instanceof ParticleEmitterShape
                || d.shape instanceof FluidExitEmitterShape
            ) {
                st.spawnBound = 0;
                if (sub.src_count === 0) this.stepsDirty = true;
            }
            // A fonte de evento (spec 047, T025): o anel do sistema de origem e o teto dos eventos de um passo.
            const event = this.eventOf(d.shape);
            if (d.shape instanceof EventEmitterShape) {
                if (event.event_ring === NONE.value) this.stepsDirty = true;
                st.spawnBound = Math.min(capacity, d.shape.from.eventCapacity * d.shape.perEvent);
            }
            if (sourceSlot === undefined) {
                // O registro da fonte ainda não está no pool: os parâmetros voltam a ser escritos no quadro seguinte.
                st.spawnBound = 0;
                st.base = undefined;
                this.stepsDirty = true;
                return;
            }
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
                    // A matriz de mundo da entidade (spec 044): as partículas nascem por ela.
                    transform_slot:
                        this.resources.poolSlotOf(Transform.worldSchema.name, st.id) ?? NONE.value,
                    shape_a: [...shape.a, 0],
                    shape_b: [...shape.b, 0],
                    shape_s: [...shape.s, 0, 0],
                    shape_c: [...(shape.c ?? [0, 0, 0]), 0],
                    burst_count: burst?.count ?? 0,
                    burst_step: burst?.step ?? NONE.value,
                    ...event,
                    ...sub,
                    mesh_tris: st.mesh?.tris ?? 0,
                    mesh_index_u16: st.mesh?.geometry.data.indices instanceof Uint16Array ? 1 : 0,
                    mesh_stride: MeshVertexSchema.stride / 4,
                    // O subemissor: a taxa por partícula por passo.
                    ...(d.shape instanceof ParticleEmitterShape
                        ? { shape_s: [d.shape.rate * stepDt, d.shape.spread, 0, 0] }
                        : {}),
                    // O volume (spec 047, T051): o centro em duas partes, a caixa, a grade e 1 ÷ a densidade cheia.
                    ...volumeShapeParams(d.shape),
                    // A origem num fluido (spec 047, C33): o layout do pool dele e a herança e o espalhamento.
                    ...this.fluidOriginParams(d.shape),
                });
        });
        this.params.flush(Math.max(1, sources.length * limit));
        sources.forEach((st, n) => {
            st.offsets = Array.from({ length: limit }, (_, k) => ({
                draw: [this.params.offset(n * limit + k)],
            }));
        });
    }
}

/** O fluido de origem de uma forma (spec 047, C33): a saída de um fluido, ou o subemissor sobre um fluido. */
function fluidOriginOf(shape: unknown): FluidBody | undefined {
    if (shape instanceof FluidExitEmitterShape) return shape.fluid;
    if (shape instanceof ParticleEmitterShape && shape.from instanceof FluidBody) return shape.from;
    return undefined;
}

/** Fontes privadas de um pipeline (chave `{ pipeline, resource }`). */
function at(
    pid: string,
    sources: readonly (readonly [WgslResource, BindingSource])[],
): Map<BindingKey, BindingSource> {
    return new Map(sources.map(([resource, source]) => [{ pipeline: pid, resource }, source]));
}
