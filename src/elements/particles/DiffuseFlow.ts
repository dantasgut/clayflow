import { BLOCK_SIZE } from '../../scene/descriptors/blockPosition';
import { Transform } from '../scene/Transform';
import { sourceOfDescriptor } from '../../scene/consumers/strategies/sourceOfDescriptor';
import { MPMFluidSchema } from '../../elements/physics/bodies/schemas/MPMFluidSchema';
import { PBFSchema } from '../../elements/physics/bodies/schemas/PBFSchema';
import { SPHSchema } from '../../elements/physics/bodies/schemas/SPHSchema';
import { SurfaceCollider } from '../physics/colliders/SurfaceCollider';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { Frame, StorageBufferSpec } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { Flow } from '../../scene/flows/Flow';
import { FlowWork, type WorkContext, type WorkPart } from '../../scene/flows/FlowWork';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    PreparedCompute,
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
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { Time } from '../../scene/time/Time';
import type { EntityId } from '../../scene/world/EntityId';
import { PerStepUniforms } from '../gpu/compute/PerStepUniforms';
import { PrefixSum } from '../gpu/compute/PrefixSum';
import { wordBuffer } from '../gpu/compute/schemas';
import { GRID_OVERFLOW_CHECK_FRAMES, SpatialHashGrid } from '../gpu/compute/SpatialHashGrid';
import { neighborResources } from '../gpu/shaders/neighborSearch';
import { PointCloudGeometry } from '../geometry/PointCloudGeometry';
import { LCPSchema } from '../physics/bodies/schemas/LCPSchema';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../physics/collision/CollisionScene';
import { GravityField } from '../physics/forcefields/GravityField';
import { ParticlePhysics } from '../physics/ParticlePhysics';
import {
    diffuseCollide,
    diffuseResources as R,
    diffuseSpawn,
    diffuseUpdate,
} from '../physics/shaders/diffuse';
import { DiffuseParticles } from './DiffuseParticles';
import { UpdateFunction } from './UpdateFunction';
import { updatePoint } from './shaders';
import { ExtensionPipelines, type PipelineVariant } from '../../scene/flows/ExtensionPipelines';
import { bindPoints } from '../../scene/shaders/bindPoints';
import { DiffuseParamsSchema, DiffuseParticleSchema } from './DiffuseSchemas';
import { ParticleRingSchema } from './EmitterSchemas';
import { particleLifeSchema } from './ParticleLife';
import { BodyRecordSchema } from '../physics/bodies/schemas/BodyRecordSchema';
import type { World } from '../../scene/world/World';
import { ShallowWater } from '../water/ShallowWater';
import { diffuseWaterSpawn, diffuseWaterUpdate } from '../water/shaders';

/** Vizinhos lidos por partícula do fluido nos potenciais. */
const MAX_NEIGHBORS = 64;

/** Slots do estágio das partículas secundárias. */
export interface DiffuseSlots extends SlotMap {
    /** Partículas secundárias com a nuvem de pontos onde são desenhadas (o estágio escreve os vértices). */
    readonly diffuse: EntitiesSlot;
    /** As secundárias com `UpdateFunction` (spec 047, T030): a função do autor depois da evolução pronta. */
    readonly functions: EntitiesSlot;
    /** Relógio da cena. */
    readonly time: SingletonSlot<false>;
    /** Gravidade uniforme (opcional; padrão −9,81 em y). */
    readonly gravity: SingletonSlot<true>;
    /** Comportamento das partículas do fluido (espaçamento, domínio). */
    readonly physics: SingletonSlot<true>;
    /** Pools dos colliders e dos corpos donos (o spray colide com os sólidos da cena). */
    readonly colliderPools: PoolsSlot;
    /** Entidades com collider. */
    readonly collision: SingletonSlot<false>;
    /** O espaço de trabalho do estágio: o de cada entidade de secundárias e os colliders (spec 039). */
    readonly work: WorkSlot<DiffuseWork>;
}

/**
 * Resource de trabalho do `DiffuseFlow` (spec 039). O trabalho de cada entidade (parâmetros, busca de vizinhos, soma de
 * prefixos, normais, contagens e posições de geração, estado) é uma parte dele, tirada quando a entidade sai ou a grade
 * muda. As normais, contagens e posições são indexadas pela partícula do fluido de origem em todo o pool dele (não por
 * entidade de secundárias), então ficam no trabalho pela capacidade da busca, não num pool de corpo.
 */
class DiffuseWork extends FlowWork {
    static readonly schema = new StructSchema('DiffuseWork', {});
}

type Ctx = TransitionContext<DiffuseSlots>;

/** Passadas da geração (entradas do `diffuse_spawn.wgsl`). */
const SPAWN_ENTRIES = ['normals', 'potential', 'spawn', 'head'] as const;

/** Os programas das secundárias da água ampla (spec 050, T078): a geração, o passo e a colisão com os vértices. */
const WATER_ENTRIES = [
    'water_count',
    'water_spawn',
    'water_head',
    'water_update',
    'collide',
] as const;

/** A meia espessura (m) da faixa da superfície da água ampla em que a secundária é espuma. */
const WATER_BAND = 0.02;

/** Estado de uma entidade de partículas secundárias. */
interface DiffuseState {
    readonly id: EntityId;
    readonly params: PerStepUniforms;
    /** A busca de vizinhos sobre o pool do fluido de origem (sem ela com a água ampla). */
    readonly search: SpatialHashGrid | undefined;
    /** A água ampla de origem (spec 050, T078), ou `undefined` com um fluido de partículas. */
    readonly water: ShallowWater | undefined;
    readonly scan: PrefixSum;
    /** Os buffers próprios da entidade no trabalho (normais, contagens, posições). */
    readonly part: WorkPart;
    readonly normals: StorageBufferSpec | undefined;
    readonly counts: StorageBufferSpec;
    readonly offsets: StorageBufferSpec;
    /** Grade da busca (recriada quando a física muda). */
    gridKey: string;
    /** Pool do fluido ligado (detecta realocação). */
    pool: StorageBufferSpec | undefined;
    /** Passos do quadro corrente (0: nada). */
    steps: number;
    /** Partículas do fluido no pool no quadro corrente. */
    fluidCount: number;
    /** Os pipelines do despacho estão prontos (conferido no evento da compilação, não por quadro). */
    ready: boolean;
    /** Os parâmetros foram escritos com o sistema e o corpo de origem nos pools (spec 047, T009). */
    written: boolean;
}

/** Grava a geração e os passos das secundárias da água ampla de uma entidade (os programas de `WATER_ENTRIES`). */
function recordWater(
    frame: Frame,
    st: DiffuseState,
    capacity: number,
    count: PreparedCompute | undefined,
    spawn: PreparedCompute | undefined,
    head: PreparedCompute | undefined,
    update: PreparedCompute | undefined,
    collide: PreparedCompute | undefined,
): void {
    if (
        count === undefined
        || spawn === undefined
        || head === undefined
        || update === undefined
        || collide === undefined
    )
        return;
    const run = (label: string, k: PreparedCompute, region: number, n: number | 'one'): void => {
        frame.compute(label, (pass) => {
            pass.bind.setPipeline(k.spec);
            k.bindTo(pass.bind, { draw: [st.params.offset(region)] });
            if (n === 'one') pass.dispatch.workgroups(1);
            else pass.dispatch.invocations(n, WORKGROUP_SIZE.value);
        });
    };
    run('DiffuseFlow.waterCount', count, 0, st.fluidCount);
    st.scan.record(frame, { src: st.counts, dst: st.offsets, count: st.fluidCount });
    run('DiffuseFlow.waterSpawn', spawn, 0, st.fluidCount);
    run('DiffuseFlow.head', head, 0, 'one');
    for (let k = 0; k < st.steps; k++) {
        run('DiffuseFlow.waterUpdate', update, 1 + k, capacity);
        run('DiffuseFlow.collide', collide, 1 + k, capacity);
    }
}

/** Os parâmetros das secundárias da água ampla `water` (os campos do fluido de partículas ficam em zero). */
function waterParams(
    water: ShallowWater,
    d: DiffuseParticles,
    cells: number,
    g: readonly number[],
    ring: number,
    first: number,
): Record<string, unknown> {
    const data = d.data;
    const [nx, nz] = water.resolution;
    const [x0, z0] = water.origin;
    return {
        fluid_count: cells,
        fluid_stride: 0,
        pos_offset: 0,
        vel_offset: 0,
        max_neighbors: 0,
        list_stride: 0,
        capacity: data.maxParticles,
        grid_x: 0,
        grid_y: 0,
        grid_z: 0,
        domain_x: 0,
        domain_y: 0,
        domain_z: 0,
        spray_max: 0,
        grid_origin: [0, 0, 0],
        cell_size: water.cell,
        gravity: [g[0] ?? 0, g[1] ?? -9.81, g[2] ?? 0],
        bound_min: [x0, -1e6, z0],
        h: water.cell,
        bound_max: [x0 + (nx - 1) * water.cell, 1e6, z0 + (nz - 1) * water.cell],
        bubble_min: 0,
        ta_min: 0,
        ta_max: 1,
        wc_min: 0,
        wc_max: 1,
        k_min: 0,
        k_max: 1,
        k_ta: 0,
        k_wc: 0,
        // A fração de vida do desenho é sobre a maior vida.
        lifetime: data.breaking.life[1] ?? 4.8,
        air_drag: data.airDrag,
        buoyancy: 0,
        bubble_drag: 0,
        spawn_radius: 0,
        spawn_spread: 0,
        spray_aging: 1,
        step: 0,
        source_record: 0,
        ring,
        first,
        block_offset: NONE.value,
        anchor: [0, 0, 0, 0],
        record_slot: 0,
        water_rate: data.breaking.rate,
        water_spray: data.breaking.spray,
        life_min: data.breaking.life[0] ?? 1.4,
        life_max: data.breaking.life[1] ?? 4.8,
        water_rise: data.breaking.rise,
        water_power: data.breaking.fullPower,
        water_band: WATER_BAND,
    };
}

/**
 * DiffuseFlow — partículas secundárias dos fluidos de partículas (spec 010; Ihmsen et al. 2012). Para cada
 * `DiffuseParticles`, depois do solver do fluido: a busca de vizinhos própria sobre o pool do fluido; normais de
 * superfície; potenciais (ar aprisionado, crista, energia cinética) e o número de partículas a gerar por partícula do
 * fluido; soma de prefixos e criação no anel em lugares determinísticos; depois, por passo fixo, a classificação pela
 * vizinhança e a dinâmica de spray, espuma e bolha, a colisão com os colliders e os vértices do desenho.
 *
 * Usa o estado do fluido no fim do quadro (o solver roda os seus passos antes): a quantidade e o lugar das
 * partículas geradas dependem da taxa de quadros — detalhe visual, fora das trajetórias do fluido.
 */
export class DiffuseFlow extends Flow<DiffuseSlots, 'idle'> {
    readonly type = 'DiffuseFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        // O sistema de cada entidade (spec 047, T009): as partículas, a vida e o anel, nos pools.
        use.pool(DiffuseParticleSchema.name, { access: 'readWrite' }),
        use.pool(particleLifeSchema(DiffuseParticleSchema).name, { access: 'readWrite' }),
        // Os anéis de todos os sistemas (o estágio das partículas de efeito escreve os dele depois: ele lê as geometrias
        // que este escreve, a nuvem de pontos).
        use.pool(ParticleRingSchema.name, { access: 'readWrite', after: ['FluidSourceFlow'] }),
        // As partículas do fluido de origem como o solver e o contato entre solvers as deixam, antes de o campo devolver
        // os pingos. Depois do contato: o grupo de subpassos dos solvers (spec 045, T051b) grava inteiro, sem estágio do
        // meio que leia um pool antes de um membro escrevê-lo.
        use.pool(SPHSchema.name, { after: ['SPHFlow', 'ParticleContactFlow'] }),
        use.pool(PBFSchema.name, { after: ['PBFFlow', 'ParticleContactFlow'] }),
        use.pool(MPMFluidSchema.name, { after: ['MPMFlow', 'ParticleContactFlow'] }),
        // A água ampla como origem (spec 050, T078): as águas rasas e o registro da quebra do quadro.
        use.descriptor(ShallowWater.schema, 'params'),
        // O chão, depois do estágio dos grafos (o grafo da entidade o grava ali; gravado no de consulta, o do quadro anterior:
        // o chão não muda de um quadro para o outro).
        use.descriptor(ShallowWater.schema, 'ground', { after: ['GraphFlow'] }),
        use.descriptor(ShallowWater.schema, 'state', { after: ['ShallowWaterFlow'] }),
        use.descriptor(ShallowWater.schema, 'surf', { after: ['ShallowWaterFlow'] }),
    ];
    readonly slots: DiffuseSlots;
    /** Os registros de todas as formas das funções `particle_update` (spec 031, R8; spec 047, T030). */
    override readonly listens = [updatePoint];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    /** O mundo: a entidade do corpo de fluido de origem (o registro dele nos parâmetros). */
    private readonly world: World;
    private readonly states = new Map<EntityId, DiffuseState>();
    /** O pipeline do passo de cada entidade (pela `UpdateFunction` dela), ativo ao compilar (spec 047, T030). */
    private readonly updatePipelines = new ExtensionPipelines<EntityId>();
    private dirty = true;
    /**
     * Os parâmetros esperam ser escritos: só um evento os marca (as entidades e os slots, as secundárias, a física ou a
     * gravidade enviadas) — e o que o motor não avisa, visto por comparação (as partículas do fluido no pool, o teto de
     * passos do relógio).
     */
    private paramsDirty = true;
    private seenSteps = -1;
    private readonly stopListening: () => void;

    constructor(ctx: FlowContext) {
        super();
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            const r = e.payload.resource;
            if (
                r instanceof DiffuseParticles
                || r instanceof GravityField
                || r instanceof ParticlePhysics
            )
                this.paramsDirty = true;
        });
        const work = new DiffuseWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            diffuse: slot.entities({
                all: [DiffuseParticles, PointCloudGeometry],
                owns: [[PointCloudGeometry, 'vertices']],
            }),
            functions: slot.entities({ all: [DiffuseParticles, UpdateFunction] }),
            time: slot.singleton(Time.schema),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            physics: slot.singleton(ParticlePhysics.schema, { optional: true }),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS, LCPSchema.name], { access: 'read' }),
            collision: slot.singleton(CollisionScene.schema),
            work: slot.work(() => work),
        };
        this.resources = ctx.resources;
        this.world = ctx.world;
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
                this.paramsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        changed.run();
                        c.timer(GRID_OVERFLOW_CHECK_FRAMES);
                    },
                },
                // O contador de estouro da vizinhança de cada fluido (spec 046, R15); sem fluido, a espera seguinte.
                timerElapsed: {
                    run: (_e, c) => {
                        if (this.states.size === 0) c.timer(GRID_OVERFLOW_CHECK_FRAMES);
                        for (const st of this.states.values()) st.search?.readOverflow(c);
                    },
                },
                readDelivered: {
                    run: (e, c) => {
                        for (const st of this.states.values())
                            if (st.search?.overflowDelivered(e, c) === true) return;
                    },
                },
                slotLost: changed,
                slotChanged: changed,
                entitiesChanged: changed,
                poolReallocated: changed,
                // O registro de uma `UpdateFunction` escrito (spec 047, T030): os parâmetros levam o slot dele.
                poolWritten: changed,
                bindGroupReplaced: 'ignore',
                // Os pipelines prontos (spec 043): a marca de produção só vale com o despacho garantido.
                pipelinesCompiled: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'pipelinesCompiled' && e.pipeline !== undefined)
                            this.updatePipelines.compiled(e.pipeline, c);
                        this.checkReady(c);
                    },
                },
                pipelineRejected: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'pipelineRejected')
                            this.updatePipelines.rejected(e.pipeline, c);
                        this.checkReady(c);
                    },
                },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.sync(c);
                        this.watch(c);
                        this.writeParams(c);
                        // A marca diz a verdade (spec 043: ela gira a série dos pontos): escritos só no quadro em que o
                        // despacho roda — com passo, com fluido e com os pipelines prontos.
                        for (const e of c.bound.slots.diffuse.entries) {
                            const st = this.states.get(e.entityId);
                            c.produced(
                                e.get(PointCloudGeometry),
                                'vertices',
                                st?.ready === true
                                    && st.written
                                    && st.steps !== 0
                                    && st.fluidCount !== 0,
                            );
                        }
                    },
                },
            },
        };
    }

    /** Geração uma vez por quadro e um passo de dinâmica por passo fixo, por entidade. */
    dispatch(frame: Frame, bound: BoundFlow<DiffuseSlots>): void {
        for (const st of this.states.values()) {
            if (st.steps === 0 || st.fluidCount === 0 || !st.written) continue;
            const entry = bound.slots.diffuse.entry(st.id);
            if (entry === undefined) continue;
            const capacity = entry.get(DiffuseParticles).data.maxParticles;
            const p = (name: string): PreparedCompute | undefined => {
                const x = bound.pipelines.get(`diffuse_${name}:${st.id}`);
                return x?.role === 'compute' && x.ready ? x : undefined;
            };
            if (st.search === undefined) {
                recordWater(
                    frame,
                    st,
                    capacity,
                    p('water_count'),
                    p('water_spawn'),
                    p('water_head'),
                    p('water_update'),
                    p('collide'),
                );
                continue;
            }
            const spawn = SPAWN_ENTRIES.map(p);
            const updateId = this.updatePipelines.active(st.id)?.id;
            const updatePass = updateId === undefined ? undefined : bound.pipelines.get(updateId);
            const update =
                updatePass?.role === 'compute' && updatePass.ready ? updatePass : undefined;
            const collide = p('collide');
            if (spawn.some((x) => x === undefined) || update === undefined || collide === undefined)
                continue;
            const [normals, potential, create, head] = spawn as PreparedCompute[];
            const run = (
                label: string,
                k: PreparedCompute,
                region: number,
                count: number | 'one',
            ) => {
                frame.compute(label, (pass) => {
                    pass.bind.setPipeline(k.spec);
                    k.bindTo(pass.bind, { draw: [st.params.offset(region)] });
                    if (count === 'one') pass.dispatch.workgroups(1);
                    else pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
                });
            };
            st.search.record(frame, st.fluidCount);
            run('DiffuseFlow.normals', normals!, 0, st.fluidCount);
            run('DiffuseFlow.potential', potential!, 0, st.fluidCount);
            st.scan.record(frame, { src: st.counts, dst: st.offsets, count: st.fluidCount });
            run('DiffuseFlow.spawn', create!, 0, st.fluidCount);
            run('DiffuseFlow.head', head!, 0, 'one');
            for (let k = 0; k < st.steps; k++) {
                run('DiffuseFlow.update', update, 1 + k, capacity);
                run('DiffuseFlow.collide', collide, 1 + k, capacity);
            }
        }
    }

    /** Libera os kernels de cada entidade (os buffers são do `DiffuseWork` e saem da cena com ele). */
    override dispose(): void {
        this.stopListening();
        for (const st of this.states.values()) this.destroyState(st);
        this.states.clear();
    }

    /** Libera os kernels da entidade e tira o trabalho dela do `DiffuseWork` (a C2 libera os buffers). */
    private destroyState(st: DiffuseState): void {
        st.search?.dispose();
        st.scan.destroy();
        const work = this.work.work;
        work.drop(st.scan);
        work.drop(st.params);
        work.drop(st.part);
    }

    /** Entidades presentes: estado, busca de vizinhos sobre o pool do fluido, bindings e pipelines. */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        const physics =
            (ctx.bound.slots.physics?.resource as ParticlePhysics | undefined)
            ?? ParticlePhysics.defaults;
        const h = 2 * physics.particleSpacing;
        const grid = physics.gridFor(h);
        const gridBase = `${grid.cellSize}|${grid.gridDim.join(',')}|${grid.origin.join(',')}`;
        const limit = this.work.core.capabilities().limits.maxStorageBufferBindingSize;
        const present = new Set<EntityId>();
        for (const entry of ctx.bound.slots.diffuse.entries) {
            const id = entry.entityId;
            present.add(id);
            const diffuse = entry.get(DiffuseParticles);
            const water = diffuse.water;
            if (water !== undefined) {
                this.syncWater(ctx, id, entry.get(PointCloudGeometry), water);
                const moved = entry.resources.find((r): r is Transform => r instanceof Transform);
                // As secundárias da água ampla ficam nas coordenadas do corpo de águas rasas (o mundo).
                if (moved?.data.position.some((v, k) => v !== (k === 3 ? 1 : 0)) === true)
                    moved.data.position = [0, 0, 0, 1];
                continue;
            }
            const fluid = diffuse.fluid;
            if (fluid === undefined) continue;
            // O desenho pela âncora do domínio (spec 044): os pontos saem locais a ela, e o `Transform` da entidade (o
            // que o `DiffuseParticles` cria) fica no canto dela — gravado só quando ela muda.
            const transform = entry.resources.find((r): r is Transform => r instanceof Transform);
            const at = physics.anchor.map((b) => b * BLOCK_SIZE);
            if (transform !== undefined && at.some((v, k) => transform.data.position[k] !== v))
                transform.data.position = [...at, 1];
            // O sistema das secundárias (spec 047, T009): os pools dele.
            const particles = this.resources.poolBufferSpec(DiffuseParticleSchema.name);
            const life = this.resources.poolBufferSpec(
                particleLifeSchema(DiffuseParticleSchema).name,
            );
            const rings = this.resources.poolBufferSpec(ParticleRingSchema.name);
            // Os pontos pela série (spec 043): a fatia atual, que o bind group acompanha.
            const vertices = sourceOfDescriptor(
                this.resources,
                entry.get(PointCloudGeometry),
                'vertices',
            );
            const schema = fluid.particleSchema;
            // A busca e os buffers por partícula do tamanho do pool do fluido (dobrando a partir da base), até o que o
            // adaptador comporta: o estado é refeito quando muda.
            const capacity = SpatialHashGrid.neighborCapacityFor(
                'DiffuseFlow',
                this.resources.poolCount(schema.name),
                MAX_NEIGHBORS,
                limit,
            );
            const gridKey = `${gridBase}|${capacity}`;
            const pool = this.resources.poolBufferSpec(schema.name);
            const live = this.resources.poolLiveBuffer(schema.name);
            const fluidLife = this.resources.poolBufferSpec(particleLifeSchema(schema).name);
            if (
                particles === undefined
                || life === undefined
                || rings === undefined
                || vertices === undefined
                || pool === undefined
                || live === undefined
                || fluidLife === undefined
            )
                continue;
            let st = this.states.get(id);
            if (st !== undefined && st.gridKey !== gridKey) {
                this.releasePipelines(ctx, st);
                this.destroyState(st);
                this.states.delete(id);
                st = undefined;
            }
            if (st === undefined) {
                st = this.createState(id, schema.stride / 4, grid, gridKey, capacity);
                this.states.set(id, st);
            }
            const search = st.search;
            const normals = st.normals;
            if (search === undefined || normals === undefined) continue;
            search.prepareParticles(pool, live, 1);
            st.scan.prepare(st.offsets, 1);
            st.pool = pool;
            const g = search.tableView;
            const shared: [WgslResource, BindingSource][] = [
                [R.params, st.params.source()],
                [R.fluid, pool],
                [R.fluidLive, live],
                [R.fluidLife, fluidLife],
                [R.neighborList, search.neighborList],
                [R.neighborCount, search.neighborCount],
                [R.normals, normals],
                [R.counts, st.counts],
                [R.offsets, st.offsets],
                [R.particles, particles],
                [R.life, life],
                [R.rings, rings],
                [neighborResources.cellStart, g.cellStart],
                [R.cellCount, g.cellCount],
                [neighborResources.sortedParticlesRead, g.sortedParticles],
                [R.vertices, vertices],
            ];
            const prepare = (name: string, shader: WgslModule, entry: string): void => {
                const pid = `diffuse_${name}:${id}`;
                ctx.bind(
                    new Map<BindingKey, BindingSource>(
                        shared.map(([resource, source]) => [{ pipeline: pid, resource }, source]),
                    ),
                );
                ctx.prepare({
                    id: pid,
                    role: 'compute',
                    shader,
                    entryPoints: [entry],
                });
            };
            for (const e of SPAWN_ENTRIES) prepare(e, diffuseSpawn, `diffuse_${e}_main`);
            // O passo, pela função do autor (spec 047, T030): a nova vale ao compilar; rejeitada, segue a anterior.
            const fn = ctx.bound.slots.functions.entry(id)?.get(UpdateFunction);
            const key = fn?.module.name ?? 'ready';
            const next: PipelineVariant = { key, id: `diffuse_update:${id}:${key}` };
            for (const { id: pid } of this.updatePipelines.bindable(id, next))
                ctx.bind(
                    new Map<BindingKey, BindingSource>(
                        shared.map(([resource, source]) => [{ pipeline: pid, resource }, source]),
                    ),
                );
            this.updatePipelines.select(
                id,
                next,
                ({ id: pid }) =>
                    ctx.prepare({
                        id: pid,
                        role: 'compute',
                        shader:
                            fn === undefined
                                ? diffuseUpdate
                                : bindPoints(diffuseUpdate, new Map([[updatePoint, fn.module]])),
                        entryPoints: ['diffuse_update_main'],
                        ...(fn === undefined ? {} : { verify: true, extensions: [fn] }),
                    }).ready,
            );
            prepare('collide', diffuseCollide, 'diffuse_collide_main');
        }
        for (const [id, st] of [...this.states]) {
            if (present.has(id)) continue;
            this.releasePipelines(ctx, st);
            this.destroyState(st);
            this.states.delete(id);
        }
        this.updatePipelines.retain(ctx, present);
        // Os pipelines preparados agora (ou que já estavam prontos): a prontidão confere de novo.
        this.checkReady(ctx);
    }

    private createState(
        id: EntityId,
        strideF32: number,
        grid: ReturnType<ParticlePhysics['gridFor']>,
        gridKey: string,
        capacity: number,
    ): DiffuseState {
        // Normais, contagens e posições de geração por partícula do fluido, e o estado da entidade (spec 039).
        const own = (name: string): string => `diffuse_${name}:${id}:${gridKey}`;
        const part: WorkPart = {
            descriptors: () => [
                wordBuffer(own('normals'), capacity * 16),
                wordBuffer(own('counts'), capacity * 4),
                wordBuffer(own('offsets'), capacity * 4),
            ],
        };
        this.work.work.use(part);
        const storage = (name: string): StorageBufferSpec =>
            this.resources.bufferOf(this.work.work, own(name)) as StorageBufferSpec;
        const search = new SpatialHashGrid(this.work, {
            discriminator: `ns:diffuse:${id}:${gridKey}`,
            label: 'NS',
            table: {
                maxParticles: capacity,
                particleStrideF32: strideF32,
                cellSize: grid.cellSize,
                gridDim: grid.gridDim,
                origin: grid.origin,
            },
            neighbors: { max: MAX_NEIGHBORS },
        });
        const params = new PerStepUniforms(this.work, {
            id: `diffuse_params:${id}:${gridKey}`,
            schema: DiffuseParamsSchema,
        });
        params.reserve(1 + 4);
        return {
            id,
            params,
            search,
            water: undefined,
            scan: new PrefixSum(this.work, {
                discriminator: `diffuse_scan:${id}:${gridKey}`,
                capacity,
            }),
            part,
            normals: storage('normals'),
            counts: storage('counts'),
            offsets: storage('offsets'),
            gridKey,
            pool: undefined,
            steps: 0,
            fluidCount: 0,
            ready: false,
            written: false,
        };
    }

    /** O slot do registro da `UpdateFunction` das secundárias `id` (0 sem ela). */
    private recordOf(ctx: Ctx, id: EntityId): number {
        const fn = ctx.bound.slots.functions.entry(id)?.get(UpdateFunction);
        return fn === undefined ? 0 : (this.resources.poolSlotOf(fn.record.name, id) ?? 0);
    }

    private releasePipelines(ctx: Ctx, st: DiffuseState): void {
        const entries = st.search === undefined ? WATER_ENTRIES : [...SPAWN_ENTRIES, 'collide'];
        for (const e of entries) ctx.release(`diffuse_${e}:${st.id}`);
    }

    /**
     * As secundárias da água ampla (spec 050, T078): o estado (as contagens por célula das águas rasas, a soma de
     * prefixos), os bindings e os programas — a geração pela potência dissipada na quebra, o passo pela superfície das
     * águas rasas, a colisão e os vértices.
     */
    private syncWater(
        ctx: Ctx,
        id: EntityId,
        geometry: PointCloudGeometry,
        water: ShallowWater,
    ): void {
        const particles = this.resources.poolBufferSpec(DiffuseParticleSchema.name);
        const life = this.resources.poolBufferSpec(particleLifeSchema(DiffuseParticleSchema).name);
        const rings = this.resources.poolBufferSpec(ParticleRingSchema.name);
        const vertices = sourceOfDescriptor(this.resources, geometry, 'vertices');
        if (
            particles === undefined
            || life === undefined
            || rings === undefined
            || vertices === undefined
        )
            return;
        const gridKey = `water|${water.cells}`;
        let st = this.states.get(id);
        if (st !== undefined && st.gridKey !== gridKey) {
            this.releasePipelines(ctx, st);
            this.destroyState(st);
            this.states.delete(id);
            st = undefined;
        }
        if (st === undefined) {
            st = this.createWaterState(id, water, gridKey);
            this.states.set(id, st);
        }
        st.scan.prepare(st.offsets, 1);
        const shared: [WgslResource, BindingSource][] = [
            [R.params, st.params.source()],
            [R.counts, st.counts],
            [R.offsets, st.offsets],
            [R.particles, particles],
            [R.life, life],
            [R.rings, rings],
            [R.vertices, vertices],
        ];
        const prepare = (name: string, shader: WgslModule, entry: string): void => {
            const pid = `diffuse_${name}:${id}`;
            ctx.bind(
                new Map<BindingKey, BindingSource>(
                    shared.map(([resource, source]) => [{ pipeline: pid, resource }, source]),
                ),
            );
            ctx.prepare({ id: pid, role: 'compute', shader, entryPoints: [entry] });
        };
        prepare('water_count', diffuseWaterSpawn, 'diffuse_water_count_main');
        prepare('water_spawn', diffuseWaterSpawn, 'diffuse_water_spawn_main');
        prepare('water_head', diffuseWaterSpawn, 'diffuse_water_head_main');
        prepare('water_update', diffuseWaterUpdate, 'diffuse_water_update_main');
        prepare('collide', diffuseCollide, 'diffuse_collide_main');
    }

    private createWaterState(id: EntityId, water: ShallowWater, gridKey: string): DiffuseState {
        const own = (name: string): string => `diffuse_${name}:${id}:${gridKey}`;
        const part: WorkPart = {
            descriptors: () => [
                wordBuffer(own('counts'), water.cells * 4),
                wordBuffer(own('offsets'), water.cells * 4),
            ],
        };
        this.work.work.use(part);
        const storage = (name: string): StorageBufferSpec =>
            this.resources.bufferOf(this.work.work, own(name)) as StorageBufferSpec;
        const params = new PerStepUniforms(this.work, {
            id: `diffuse_params:${id}:${gridKey}`,
            schema: DiffuseParamsSchema,
        });
        params.reserve(1 + 4);
        return {
            id,
            params,
            search: undefined,
            water,
            scan: new PrefixSum(this.work, {
                discriminator: `diffuse_scan:${id}:${gridKey}`,
                capacity: water.cells,
            }),
            part,
            normals: undefined,
            counts: storage('counts'),
            offsets: storage('offsets'),
            gridKey,
            pool: undefined,
            steps: 0,
            fluidCount: 0,
            ready: false,
            written: false,
        };
    }

    /** Os pipelines do despacho de cada entidade estão prontos? (no evento da compilação e quando eles são preparados) */
    private checkReady(ctx: Ctx): void {
        for (const st of this.states.values()) {
            if (st.search === undefined) {
                st.ready = WATER_ENTRIES.every(
                    (name) => ctx.bound.pipelines.get(`diffuse_${name}:${st.id}`)?.ready === true,
                );
                continue;
            }
            const update = this.updatePipelines.active(st.id)?.id;
            st.ready =
                [...SPAWN_ENTRIES, 'collide'].every(
                    (name) => ctx.bound.pipelines.get(`diffuse_${name}:${st.id}`)?.ready === true,
                )
                && update !== undefined
                && ctx.bound.pipelines.get(update)?.ready === true;
        }
    }

    /**
     * Por quadro: os passos a gravar e, por comparação, o que o motor não avisa — as partículas do fluido no pool e o
     * teto de passos do relógio.
     */
    private watch(ctx: Ctx): void {
        const { diffuse, time } = ctx.bound.slots;
        const clock = time.resource as Time;
        if (clock.stepLimit !== this.seenSteps) this.paramsDirty = true;
        for (const st of this.states.values()) {
            st.steps = clock.steps;
            const entry = diffuse.entry(st.id);
            if (entry === undefined) continue;
            const fluid = entry.get(DiffuseParticles).fluid;
            if (st.search === undefined || fluid === undefined) {
                // A água ampla: uma contagem por célula das águas rasas (com o chão delas já gravado).
                const cells = st.water !== undefined && st.water.seeded > 0 ? st.water.cells : 0;
                if (cells !== st.fluidCount) this.paramsDirty = true;
                st.fluidCount = cells;
                continue;
            }
            const count = Math.min(
                this.resources.poolCount(fluid.particleSchema.name),
                st.search.particleCapacity,
            );
            // O pool cresceu além da busca: o estado é refeito do tamanho novo.
            if (this.resources.poolCount(fluid.particleSchema.name) > st.search.particleCapacity)
                this.dirty = true;
            if (count !== st.fluidCount) this.paramsDirty = true;
            st.fluidCount = count;
        }
    }

    /**
     * Quando um evento marca: os parâmetros da geração (região 0) e de todos os passos de dinâmica que um quadro pode
     * ter (as regiões 1 + k; o teto de passos do relógio). A duração, o tempo e a semente saem do relógio da cena nos
     * kernels; cada região de dinâmica leva só o passo dela.
     */
    private writeParams(ctx: Ctx): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const { diffuse, time, gravity } = ctx.bound.slots;
        const clock = time.resource as Time;
        const steps = clock.stepLimit;
        this.seenSteps = steps;
        const physics =
            (ctx.bound.slots.physics?.resource as ParticlePhysics | undefined)
            ?? ParticlePhysics.defaults;
        const g = (gravity?.resource as GravityField | undefined)?.uniformAcceleration() ?? [
            0, -9.81, 0, 0,
        ];
        for (const st of this.states.values()) {
            const entry = diffuse.entry(st.id);
            if (entry === undefined || st.fluidCount === 0) continue;
            const d = entry.get(DiffuseParticles);
            // O sistema das secundárias e o corpo de origem nos pools (spec 047, T009); antes de chegarem, de novo no
            // quadro seguinte.
            const range = this.resources.poolRangeOf(DiffuseParticleSchema.name, st.id);
            const ring = this.resources.poolSlotOf(ParticleRingSchema.name, st.id);
            const fluid = d.fluid;
            if (st.search === undefined || fluid === undefined) {
                st.written = false;
                if (st.water === undefined || range === undefined || ring === undefined) {
                    this.paramsDirty = true;
                    continue;
                }
                if (st.params.reserve(1 + steps)) this.dirty = true;
                const base = waterParams(st.water, d, st.fluidCount, g, ring, range.first);
                st.params.write(0, base);
                for (let k = 0; k < steps; k++) st.params.write(1 + k, { ...base, step: k });
                st.params.flush(1 + steps);
                st.written = true;
                continue;
            }
            const schema = fluid.particleSchema;
            const sourceId = this.world.entityIdOfResource(fluid);
            const sourceRecord =
                sourceId === undefined
                    ? undefined
                    : this.resources.poolSlotOf(BodyRecordSchema.name, sourceId);
            if (range === undefined || ring === undefined || sourceRecord === undefined) {
                st.written = false;
                this.paramsDirty = true;
                continue;
            }
            if (st.params.reserve(1 + steps)) this.dirty = true;
            const grid = st.search.tableView;
            const data = d.data;
            const s = physics.particleSpacing;
            const base = {
                fluid_count: st.fluidCount,
                fluid_stride: schema.stride / 4,
                pos_offset: schema.offsetOf('pos') / 4,
                vel_offset: schema.offsetOf('vel') / 4,
                max_neighbors: MAX_NEIGHBORS,
                list_stride: st.search.particleCapacity,
                capacity: data.maxParticles,
                grid_x: grid.tableDim[0],
                grid_y: grid.tableDim[1],
                grid_z: grid.tableDim[2],
                domain_x: grid.gridDim[0],
                domain_y: grid.gridDim[1],
                domain_z: grid.gridDim[2],
                spray_max: data.sprayNeighbors,
                grid_origin: [...grid.origin],
                cell_size: grid.cellSize,
                gravity: [g[0] ?? 0, g[1] ?? -9.81, g[2] ?? 0],
                bound_min: physics.domainMin,
                h: 2 * s,
                bound_max: physics.domainMax,
                bubble_min: data.bubbleNeighbors,
                ta_min: data.trappedAir[0],
                ta_max: data.trappedAir[1],
                wc_min: data.waveCrest[0],
                wc_max: data.waveCrest[1],
                k_min: data.kinetic[0],
                k_max: data.kinetic[1],
                k_ta: data.trappedAirRate,
                k_wc: data.waveCrestRate,
                lifetime: data.lifetime,
                air_drag: data.airDrag,
                buoyancy: data.buoyancy,
                bubble_drag: data.bubbleDrag,
                spawn_radius: 0.5 * s,
                spawn_spread: 0.1,
                spray_aging: data.sprayAging,
                step: 0,
                source_record: sourceRecord,
                ring,
                first: range.first,
                block_offset: schema.fields.has('block')
                    ? schema.offsetOf('block') / 4
                    : NONE.value,
                anchor: [...physics.anchor, 0],
                record_slot: this.recordOf(ctx, st.id),
                water_rate: 0,
                water_spray: 0,
                life_min: 0,
                life_max: 0,
                water_rise: 0,
                water_power: 0,
                water_band: 0,
            };
            st.params.write(0, base);
            for (let k = 0; k < steps; k++) st.params.write(1 + k, { ...base, step: k });
            st.params.flush(1 + steps);
            st.written = true;
        }
        if (this.dirty) this.sync(ctx);
    }
}
