import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import { WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import type { BindingKey, BindingSource } from '../../../scene/flows/FlowBinding';
import { surfaceResources } from '../../geometry/shaders';
import { NONE as ENGINE_NONE } from '../../../scene/shaders/engineConstants';
import type {
    EngineCore,
    Frame,
    StorageBufferSpec,
    UniformBufferSpec,
} from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { FlowWork, type WorkContext, type WorkPart } from '../../../scene/flows/FlowWork';
import { ExtensionPipelines, type PipelineVariant } from '../../../scene/flows/ExtensionPipelines';
import { Flow } from '../../../scene/flows/Flow';
import type {
    BoundFlow,
    PreparedCompute,
    TransitionContext,
} from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type EntitiesSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import { Time } from '../../../scene/time/Time';
import { LevelsColliderCopy } from '../collision/LevelsColliderCopy';
import type { EntityId } from '../../../scene/world/EntityId';
import { SpaceFunction } from '../../extension/SpaceFunction';
import { SurfaceFunction } from '../../extension/SurfaceFunction';
import { TransformFunction } from '../../extension/TransformFunction';
import { ParametricSurface, SURFACE_PRESET_INDEX } from '../../geometry/ParametricSurface';
import { SurfaceParamsSchema } from '../../geometry/SurfaceSchemas';
import { surfacePoint, surfaceTangents, surfaceTangentsAnalytic } from '../../geometry/shaders';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { wordBuffer } from '../../gpu/compute/schemas';
import { Parent } from '../../scene/Parent';
import { Transform } from '../../scene/Transform';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import { MeshCollider } from '../colliders/MeshCollider';
import {
    SurfaceBakeParamsSchema,
    surfaceColliderBuild,
    meshColliderVertices,
    surfaceColliderMeshBuild,
    surfaceColliderMeshPoints,
    surfaceColliderPoints,
    surfaceBakeResources as B,
    surfaceMeshBoxes,
    surfaceColliderMeshGather,
    surfaceMeshBuild,
    meshSourceResources,
} from '../shaders/surfaceCollider';
import { sourceOfDescriptor } from '../../../scene/consumers/strategies/sourceOfDescriptor';
import { GraphGeometry } from '../../geometry/GraphGeometry';
import { PairTree } from '../collision/PairTree';
import { collisionTreeResources } from '../shaders/collision';

const WORKGROUP = ENGINE_WORKGROUP_SIZE.value;
const NONE = ENGINE_NONE.value;

/** Slots do estágio dos colliders de superfície. */
export interface SurfaceColliderSlots extends SlotMap {
    /** Superfícies colidíveis. */
    readonly colliders: EntitiesSlot;
    /** Superfícies colidíveis com `SurfaceFunction`. */
    readonly functions: EntitiesSlot;
    /** Colisores de malha (P2): o campo construído dos triângulos do próprio colisor. */
    readonly meshes: EntitiesSlot;
    /** Colisores de níveis de altura (spec 050): os níveis gravados pelo grafo da mesma entidade. */
    readonly leveled: EntitiesSlot;
    /** Pool do campo (cabeçalho e valores de todos os colliders de superfície). */
    readonly fields: PoolSlot<false>;
    /** Funções `space` da cena (com alguma, a superfície anima). */
    readonly spaces: EntitiesSlot;
    /** Pool das matrizes de mundo (transformação por função ou por hierarquia). */
    readonly worlds: PoolSlot<true>;
    /** Relógio da cena (opcional; sem ele, tempo 0 e uma cópia). */
    readonly time: SingletonSlot<true>;
    /** O espaço de trabalho: o rascunho e os parâmetros de cada colisor, o substituto das matrizes (spec 039). */
    readonly work: WorkSlot<SurfaceColliderWork>;
}

/** Resource de trabalho do `SurfaceColliderFlow` (spec 039). */
class SurfaceColliderWork extends FlowWork {
    static readonly schema = new StructSchema('SurfaceColliderWork', {});
}

type Ctx = TransitionContext<SurfaceColliderSlots>;

/** Passadas da construção, por modo (entradas do `surface_collider_build.wgsl`). */
const BUILD_ENTRIES = {
    height: ['scb_clear', 'scb_header', 'scb_height', 'scb_height_finish'],
    distance: [
        'scb_clear',
        'scb_header',
        'scb_seed',
        'scb_seed_id',
        'scb_jfa',
        'scb_distance_finish',
    ],
    // O colisor de malha (P2): as passadas da distância, com o sinal pela paridade no lugar da normal.
    mesh: [
        'scb_clear',
        'scb_header',
        'scb_seed',
        'scb_seed_id',
        'scb_jfa',
        'scb_mesh_clear',
        'scb_mesh_parity',
        'scb_mesh_finish',
    ],
} as const;

/** Geometria de um colisor (muda ⇒ rascunho e pipelines refeitos). */
interface Shape {
    readonly key: string;
    readonly mode: 'height' | 'distance';
    /** As passadas da construção (`BUILD_ENTRIES`): as do modo, ou as da malha. */
    readonly build: keyof typeof BUILD_ENTRIES;
    readonly nu: number;
    readonly nv: number;
    readonly samples: number;
    readonly tris: number;
    readonly cells: number;
    /** Invocações da paridade da malha: uma por triângulo e por fatia z do campo. */
    readonly parityItems: number;
    readonly copies: number;
    /** Passos do jump flooding (do maior para 1, e mais um de 1). */
    readonly jfa: readonly number[];
}

/** Estado de um colisor: forma, rascunho, parâmetros e o que construir no quadro (a amostragem fica em `pointPipelines`). */
interface ColliderState {
    readonly id: EntityId;
    shape: Shape;
    /** Os descritores do rascunho e dos parâmetros da superfície no trabalho (saem com o estado). */
    readonly part: WorkPart;
    /** Id do descritor dos parâmetros da superfície (escritos na hora pela C2). */
    readonly surfaceParamsId: string;
    readonly surfaceParams: UniformBufferSpec;
    readonly bake: PerStepUniforms;
    points: StorageBufferSpec;
    bounds: StorageBufferSpec;
    cells: StorageBufferSpec;
    ids: StorageBufferSpec;
    /** Construir no próximo quadro (entrou, mudou, campo realocado). */
    stale: boolean;
    /** A entidade mudou de lugar: a malha (P2) só refaz o cabeçalho (a transformação) — o campo local dela não muda. */
    moved: boolean;
    /** Cópias a construir neste quadro (0: nada). */
    copies: number;
    /** A superfície muda no tempo (animada, com espaço na cena, ou movida por função ou hierarquia). */
    animated: boolean;
    /** A faixa dos triângulos espera ser montada (o colisor de malha com o contato pelos triângulos, spec 046). */
    triangles: boolean;
    /** O contato do colisor: o campo, ou os triângulos (o colisor de malha que pede). */
    contact: 'field' | 'triangles';
    /** A geometria de grafo de que o colisor de malha lê os triângulos (spec 049), ou `undefined`. */
    source: GraphGeometry | undefined;
}

/** Os programas da faixa dos triângulos (uma malha por vez): os vértices, as caixas, os nós, os vizinhos e o cabeçalho. */
const MESH_ENTRIES = [
    'scb_mesh_copy',
    'scb_mesh_boxes',
    'scb_mesh_nodes',
    'scb_mesh_neighbors',
    'scb_mesh_header',
];

/**
 * SurfaceColliderFlow — constrói na GPU o campo dos `SurfaceCollider` (spec 010, R2): para cada superfície colidível,
 * a superfície é avaliada pelo mesmo `surface_at` do desenho (função da entidade ou pronta, espaço da cena) numa grade
 * de amostragem, e o campo — alturas (rasterização dos triângulos com `atomicMax`) ou distâncias com sinal (semeadura
 * exata, jump flooding, sinal pela normal) — é escrito no pool do colisor, com a caixa local, a inversa do mundo e a
 * matriz normal no cabeçalho.
 *
 * Roda na física antes dos solvers. Superfície que anima (`animated`, espaço na cena ou `TransformFunction`): uma cópia
 * por passo fixo do quadro, cada uma no tempo do fim do seu passo — os solvers leem a do passo corrente pelo cursor
 * (mesma trajetória a 30/60/144 Hz). Parada: uma cópia, construída só quando a superfície, o colisor ou o `Transform`
 * mudam. A função nova vale quando o pipeline compila; rejeitada, o último campo continua.
 */
export class SurfaceColliderFlow extends Flow<SurfaceColliderSlots, 'idle'> {
    readonly type = 'SurfaceColliderFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        // O campo é assado antes de os solvers moverem os corpos: lê as transformações do quadro anterior.,
        use.pool(Transform.schema.name, { previous: true }),
        // Os triângulos de um colisor de malha (P2), enviados na inserção.
        use.resource(MeshCollider, 'triangles'),
        // A malha que um grafo de geometria escreve (spec 049): o colisor é refeito na GPU, no quadro seguinte à gravação
        // do grafo (o estágio roda antes do grafo no quadro: lê a fatia que o quadro anterior gravou). Os índices e o
        // registro indireto saem da mesma gravação.
        use.resource(GraphGeometry, 'vertices', { previous: true }),
        use.resource(GraphGeometry, 'indices', { previous: true }),
        use.resource(GraphGeometry, 'indirect', { previous: true }),
        // Os níveis de altura que o grafo do terreno gravou (spec 050): levados ao campo no quadro seguinte, antes da
        // física (o relevo não muda no tempo; os níveis só mudam de lugar com a vista).
        use.resource(SurfaceCollider, 'levels', { previous: true }),
    ];
    readonly slots: SurfaceColliderSlots;
    /**
     * Os registros de todas as formas das funções `surface` (spec 031, R8) e o pool `Transform`: a intenção escrita no
     * slot de um colisor o reconstrói (o TRS é calculado na GPU, na construção).
     */
    override readonly listens = [surfacePoint, Transform.schema];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly core: EngineCore;
    /** Diretório da C2: o slot do registro de cada função, no pool da forma dela; os objetos do trabalho. */
    private readonly pools: ResourceDirectory;
    private readonly work: WorkContext;
    private readonly states = new Map<EntityId, ColliderState>();
    /** As cópias dos colisores de níveis de altura (spec 050) e quantos quadros ainda têm a gravar. */
    private readonly leveled = new Map<EntityId, LeveledState>();
    private readonly warnedSteps = new Set<EntityId>();
    /** Pipeline da amostragem de cada colisor (pela função da entidade, ou a pronta), ativo ao compilar. */
    private readonly pointPipelines = new ExtensionPipelines<EntityId>();
    /**
     * Os parâmetros dos colliders esperam ser escritos: só um evento os marca (os slots e as entidades, um pool
     * realocado, uma função ou uma superfície enviada, um pipeline que compilou).
     */
    private paramsDirty = true;
    private dirty = true;
    /**
     * A árvore de volumes dos triângulos (spec 046, T072): a peça do construtor da fase C, montada para uma malha por
     * vez — a que `meshCurrent` aponta, escolhida quando um evento marca (`meshDirty`).
     */
    private readonly meshTree: PairTree;
    private meshCurrent: ColliderState | null = null;
    private meshDirty = false;
    /** A malha escolhida espera a gravação da faixa dela. */
    private meshRecordDirty = false;
    private meshPrepared = false;

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        this.pools = ctx.resources;
        const work = new SurfaceColliderWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.meshTree = new PairTree(this.work, 'SurfaceColliderFlow:mesh');
        this.slots = {
            colliders: slot.entities({ all: [ParametricSurface, SurfaceCollider] }),
            functions: slot.entities({
                all: [ParametricSurface, SurfaceCollider, SurfaceFunction],
            }),
            meshes: slot.entities({ all: [MeshCollider] }),
            leveled: slot.entities({ all: [SurfaceCollider, GraphGeometry] }),
            // Regrava o campo dos colisores que mudaram; os outros ficam como estavam.
            fields: slot.pool(SurfaceCollider.cellSchema.name, { access: 'readWrite' }),
            spaces: slot.entities({ all: [SpaceFunction] }),
            // As matrizes de mundo do quadro anterior: o campo é assado antes de a física e a composição andarem.
            worlds: slot.pool(Transform.worldSchema.name, { optional: true }),
            time: slot.singleton(Time.schema, { optional: true }),
            work: slot.work(() => work),
        };
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
                this.paramsDirty = true;
            },
        };
        const restale = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
                this.paramsDirty = true;
                for (const st of this.states.values()) st.stale = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: restale,
                slotLost: changed,
                slotChanged: restale,
                entitiesChanged: changed,
                // O campo é só da GPU: realocado, é reconstruído.
                poolReallocated: restale,
                // Valores ou código de uma função; o `Transform` de um colisor.
                poolWritten: {
                    to: 'idle',
                    run: (e) => {
                        if (e.type !== 'poolWritten') return;
                        if (e.schema === Transform.schema)
                            this.transformsWritten(e.poolKey, e.ranges);
                        else restale.run();
                    },
                },
                resourceReady: {
                    to: 'idle',
                    run: (e) => {
                        if (e.type !== 'resourceReady') return;
                        if (
                            e.resource instanceof ParametricSurface
                            || e.resource instanceof SurfaceCollider
                        )
                            restale.run();
                    },
                },
                bindGroupReplaced: 'ignore',
                pipelinesCompiled: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type !== 'pipelinesCompiled' || e.pipeline === undefined) return;
                        for (const id of this.pointPipelines.compiled(e.pipeline, c)) {
                            const st = this.states.get(id);
                            if (st !== undefined) st.stale = true;
                        }
                        this.paramsDirty = true;
                    },
                },
                pipelineRejected: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'pipelineRejected')
                            this.pointPipelines.rejected(e.pipeline, c);
                    },
                },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.sync(c);
                        this.graphProduced();
                        this.plan(c);
                        if (this.meshDirty) this.selectMesh(c);
                    },
                },
            },
        };
    }

    /** Grava as passadas dos colliders a construir neste quadro. */
    dispatch(frame: Frame, bound: BoundFlow<SurfaceColliderSlots>): void {
        for (const st of this.states.values()) {
            const active = this.pointPipelines.active(st.id);
            if (st.copies === 0 || active === undefined) continue;
            const points = bound.pipelines.get(active.id);
            if (points?.role !== 'compute' || !points.ready) continue;
            const build = (entry: string): PreparedCompute | undefined => {
                const p = bound.pipelines.get(buildId(st.id, entry));
                return p?.role === 'compute' && p.ready ? p : undefined;
            };
            const entries = BUILD_ENTRIES[st.shape.build].map(build);
            if (entries.some((p) => p === undefined)) continue;
            // A malha de uma geometria de grafo (spec 049): sem a passada que reúne os triângulos pronta, espera.
            const gather =
                st.source === undefined ? undefined : bound.pipelines.get(gatherId(st.id));
            const gatherReady = gather?.role === 'compute' && gather.ready ? gather : undefined;
            if (st.source !== undefined && gatherReady === undefined) continue;
            const s = st.shape;
            const run = (p: PreparedCompute, region: number, count: number): void => {
                frame.compute('SurfaceColliderFlow', (pass) => {
                    pass.bind.setPipeline(p.spec);
                    p.bindTo(pass.bind, { draw: [st.bake.offset(region)] });
                    // As cópias ficam em sequência no índice linear.
                    pass.dispatch.invocations(count * st.copies, WORKGROUP);
                });
            };
            const [clear, header, ...rest] = entries as PreparedCompute[];
            if (s.build === 'mesh' && !st.stale) {
                // A malha que só se move: o campo local e a caixa são os mesmos; muda a transformação do cabeçalho.
                run(header!, 0, 1);
                st.moved = false;
                continue;
            }
            if (gatherReady !== undefined) run(gatherReady, 0, s.tris);
            run(clear!, 0, Math.max(s.cells, 8));
            run(points, 0, s.samples);
            run(header!, 0, 1);
            if (s.mode === 'height') {
                const [height, finish] = rest;
                run(height!, 0, s.tris);
                run(finish!, 0, s.cells);
            } else {
                const [seed, seedId, jfa, ...last] = rest;
                run(seed!, 0, s.tris);
                run(seedId!, 0, s.tris);
                s.jfa.forEach((_, p) => {
                    run(jfa!, 1 + p, s.cells);
                });
                if (s.build === 'mesh') {
                    // O sinal da malha: a paridade das faces que o raio de cada coluna cruza.
                    run(last[0]!, 0, s.cells);
                    run(last[1]!, 0, s.parityItems);
                }
                run(last.at(-1)!, 1 + s.jfa.length, s.cells);
            }
            st.stale = false;
            st.moved = false;
            // O campo da malha refeito: a faixa dos triângulos (no mesmo pool) é montada de novo.
            if (s.build === 'mesh' && st.contact === 'triangles') {
                st.triangles = true;
                this.meshDirty = true;
            }
        }
        recordLeveled(frame, this.leveled);
        // A faixa dos triângulos da malha escolhida por evento (`selectMesh`).
        if (this.meshRecordDirty) this.recordMesh(frame, bound);
    }

    /**
     * Grava a faixa dos triângulos da malha escolhida: os vértices; as caixas e, no mesmo passe, a árvore; os nós e as
     * normais vizinhas; por último o cabeçalho. Sem os programas prontos, nada (fica para o próximo quadro).
     */
    private recordMesh(frame: Frame, bound: BoundFlow<SurfaceColliderSlots>): void {
        const st = this.meshCurrent;
        if (st === null) {
            this.meshRecordDirty = false;
            return;
        }
        const ready = MESH_ENTRIES.map((e) => {
            const p = bound.pipelines.get(e);
            return p?.role === 'compute' && p.ready ? p : undefined;
        });
        if (ready.some((p) => p === undefined)) return;
        const [copy, boxes, nodes, neighbors, header] = ready as PreparedCompute[];
        const count = st.shape.tris;
        const draw = [st.bake.offset(0)];
        frame.compute('SurfaceColliderFlow.mesh', (pass) => {
            pass.bind.setPipeline(copy!.spec);
            copy!.bindTo(pass.bind, { draw });
            pass.dispatch.invocations(count, WORKGROUP);
        });
        this.meshTree.clear(frame);
        frame.compute('SurfaceColliderFlow.meshTree', (pass) => {
            pass.bind.setPipeline(boxes!.spec);
            boxes!.bindTo(pass.bind, { draw: this.meshTree.draw });
            pass.dispatch.invocations(count, WORKGROUP);
            this.meshTree.build(frame, pass, count);
        });
        frame.compute('SurfaceColliderFlow.meshFinish', (pass) => {
            pass.bind.setPipeline(nodes!.spec);
            nodes!.bindTo(pass.bind, { draw });
            pass.dispatch.invocations(2 * count - 1, WORKGROUP);
            pass.bind.setPipeline(neighbors!.spec);
            neighbors!.bindTo(pass.bind, { draw });
            pass.dispatch.invocations(count, WORKGROUP);
            pass.bind.setPipeline(header!.spec);
            header!.bindTo(pass.bind, { draw });
            pass.dispatch.workgroups(1);
        });
        st.triangles = false;
        this.meshCurrent = null;
        this.meshRecordDirty = false;
        this.meshDirty = [...this.states.values()].some((s) => s.triangles);
    }

    /**
     * Escolhe a próxima malha cuja faixa dos triângulos espera ser montada (por evento): a árvore no tamanho dela e os
     * programas ligados ao campo, aos vértices e aos parâmetros dela.
     */
    private selectMesh(ctx: Ctx): void {
        this.meshDirty = false;
        const st = [...this.states.values()].find((s) => s.triangles);
        if (st === undefined) return;
        const entry = ctx.bound.slots.meshes.entry(st.id);
        const mesh = entry?.resources.find((r): r is MeshCollider => r instanceof MeshCollider);
        const vertices =
            mesh === undefined
                ? undefined
                : (this.pools.bufferOf(mesh, 'triangles') as StorageBufferSpec | undefined);
        const fields = ctx.bound.slots.fields;
        if (vertices === undefined || fields.buffer === undefined) {
            this.meshDirty = true;
            return;
        }
        this.meshTree.prepare(st.shape.tris, 1);
        const tree = this.meshTree.sources();
        for (const e of MESH_ENTRIES) {
            const own: [WgslResource, BindingSource][] =
                e === 'scb_mesh_boxes'
                    ? [[meshColliderVertices, vertices], ...tree]
                    : [
                          [B.bake, st.bake.source()],
                          [B.field, fields.buffer],
                          [meshColliderVertices, vertices],
                          [collisionTreeResources.nodes, tree.get(collisionTreeResources.nodes)!],
                      ];
            ctx.bind(prefixed(e, own));
        }
        if (!this.meshPrepared) {
            this.meshPrepared = true;
            for (const e of MESH_ENTRIES)
                ctx.prepare({
                    id: e,
                    role: 'compute',
                    shader: e === 'scb_mesh_boxes' ? surfaceMeshBoxes : surfaceMeshBuild,
                    entryPoints: [`${e}_main`],
                });
        }
        this.meshCurrent = st;
        this.meshRecordDirty = true;
    }

    /** Esquece os estados (rascunhos, parâmetros e substitutos são do trabalho e saem da cena com ele). */
    override dispose(): void {
        this.states.clear();
    }

    /** Colliders presentes: estado, rascunho, bindings e pipelines. */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        this.syncLeveled(ctx);
        const { colliders, functions, fields, meshes } = ctx.bound.slots;
        const present = new Set<EntityId>();
        for (const entry of [...colliders.entries, ...meshes.entries]) {
            const id = entry.entityId;
            if (present.has(id)) continue;
            present.add(id);
            // O colisor de malha (P2): as amostras são os vértices dos triângulos dele.
            const mesh = entry.resources.find((r): r is MeshCollider => r instanceof MeshCollider);
            const collider = mesh ?? entry.get(SurfaceCollider);
            // Os níveis de altura (spec 050) são gravados pelo grafo de geometria do terreno, não assados aqui.
            if (collider.mode === 'levels') {
                present.delete(id);
                continue;
            }
            const shape = shapeOf(collider);
            let st = this.states.get(id);
            if (st !== undefined && st.shape.key !== shape.key) {
                this.releaseBuild(ctx, st);
                this.pointPipelines.forget(ctx, id);
                this.destroyState(st);
                this.states.delete(id);
                st = undefined;
            }
            if (st === undefined) {
                st = this.createState(id, shape);
                this.states.set(id, st);
            }
            st.stale = true;
            st.contact = mesh?.contact ?? 'field';
            st.source = mesh?.source;
            if (mesh?.source !== undefined) this.prepareGather(ctx, st, mesh);
            const fn = mesh === undefined ? functions.entry(id)?.get(SurfaceFunction) : undefined;
            const key = mesh !== undefined ? 'mesh' : (fn?.module.name ?? 'preset');
            const next: PipelineVariant = { key, id: `scb_points:${id}:${key}` };
            const shared: [WgslResource, BindingSource][] = [
                [B.bake, st.bake.source()],
                [B.points, st.points],
                [B.bounds, st.bounds],
            ];
            const vertices =
                mesh === undefined
                    ? undefined
                    : (this.pools.bufferOf(mesh, 'triangles') as StorageBufferSpec | undefined);
            if (mesh !== undefined && vertices === undefined) {
                // Os triângulos ainda por alocar: tenta de novo no próximo quadro.
                this.dirty = true;
                continue;
            }
            for (const { id: pid } of this.pointPipelines.bindable(id, next)) {
                ctx.bind(
                    prefixed(pid, [
                        ...shared,
                        vertices === undefined
                            ? ([surfaceResources.params, st.surfaceParams] as const)
                            : ([meshColliderVertices, vertices] as const),
                    ]),
                );
            }
            for (const entryName of BUILD_ENTRIES[shape.build]) {
                const pid = buildId(id, entryName);
                ctx.bind(
                    prefixed(pid, [
                        ...shared,
                        [B.cells, st.cells],
                        [B.ids, st.ids],
                        [B.field, fields.buffer],
                    ]),
                );
                ctx.prepare({
                    id: pid,
                    role: 'compute',
                    shader:
                        shape.build === 'mesh' ? surfaceColliderMeshBuild : surfaceColliderBuild,
                    entryPoints: [`${entryName}_main`],
                });
            }
            if (mesh !== undefined) {
                this.pointPipelines.select(
                    id,
                    next,
                    ({ id: pointsId }) =>
                        ctx.prepare({
                            id: pointsId,
                            role: 'compute',
                            shader: surfaceColliderMeshPoints,
                            entryPoints: ['scb_mesh_points_main'],
                        }).ready,
                );
                continue;
            }
            this.pointPipelines.select(id, next, ({ id: pointsId }) => {
                const impls = new Map([[surfacePoint, fn?.module ?? surfacePoint.ready]]);
                const shader =
                    fn === undefined
                        ? surfaceColliderPoints
                        : bindPoints(
                              surfaceColliderPoints,
                              fn.analytic
                                  ? new Map([...impls, [surfaceTangents, surfaceTangentsAnalytic]])
                                  : impls,
                          );
                return ctx.prepare({
                    id: pointsId,
                    role: 'compute',
                    shader,
                    entryPoints: ['scb_points_main'],
                    ...(fn === undefined ? {} : { verify: true, extensions: [fn] }),
                }).ready;
            });
        }
        for (const [id, st] of [...this.states]) {
            if (present.has(id)) continue;
            this.releaseBuild(ctx, st);
            this.destroyState(st);
            this.states.delete(id);
        }
        this.pointPipelines.retain(ctx, present);
    }

    /**
     * Por quadro: quem constrói e quantas cópias (a superfície animada, uma por passo do quadro; a parada, uma quando
     * marcada). Os parâmetros só quando um evento marca (`writePlan`); os tempos das cópias saem do relógio da cena no
     * kernel.
     */
    private plan(ctx: Ctx): void {
        this.writePlan(ctx);
        const steps = (ctx.bound.slots.time?.resource as Time | undefined)?.steps ?? 0;
        for (const st of this.states.values()) {
            const stepping = st.animated && steps > 0;
            if (
                stepping
                && st.shape.build !== 'mesh'
                && steps > st.shape.copies
                && !this.warnedSteps.has(st.id)
            ) {
                this.warnedSteps.add(st.id);
                console.warn(
                    `SurfaceColliderFlow: ${steps} passos no quadro e ${st.shape.copies} cópias no colisor — os `
                        + 'passos excedentes usam a última cópia (aumente `steps` do SurfaceCollider).',
                );
            }
            st.copies = stepping ? Math.min(steps, st.shape.copies) : st.stale || st.moved ? 1 : 0;
        }
    }

    /** Quando um evento marca: os parâmetros da superfície e das passadas de cada colisor. */
    private writePlan(ctx: Ctx): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const { colliders, fields, spaces, worlds, functions, meshes } = ctx.bound.slots;
        const spaced = spaces.entries.length > 0;
        for (const st of this.states.values()) {
            const entry = colliders.entry(st.id) ?? meshes.entry(st.id);
            if (entry === undefined) continue;
            const mesh = entry.resources.find((r): r is MeshCollider => r instanceof MeshCollider);
            const collider = mesh ?? entry.get(SurfaceCollider);
            const byFunction = entry.resources.some(
                (r) => r instanceof TransformFunction || r instanceof Parent,
            );
            const surface = mesh === undefined ? entry.get(ParametricSurface) : undefined;
            // A malha só muda com a transformação da entidade; a superfície, também com a função e o espaço da cena.
            st.animated =
                surface === undefined ? byFunction : surface.data.animated || spaced || byFunction;
            if (surface !== undefined)
                this.writeSurface(st, surface, functions.entry(st.id)?.get(SurfaceFunction));
            const s = st.shape;
            const base = this.bakeBase(st, collider, fields.slotOf(st.id) ?? 0, byFunction, worlds);
            const regions = 2 + s.jfa.length;
            if (st.bake.reserve(regions)) this.dirty = true;
            st.bake.write(0, base);
            s.jfa.forEach((step, p) => {
                st.bake.write(1 + p, { ...base, pass_step: step, parity: p % 2 });
            });
            st.bake.write(1 + s.jfa.length, { ...base, parity: s.jfa.length % 2 });
            st.bake.flush(regions);
        }
        // Buffer de parâmetros recriado: religa no próximo quadro (os bind groups do quadro já foram feitos).
        if (this.dirty) this.sync(ctx);
    }

    /** Os parâmetros da superfície paramétrica de um colisor (o domínio, a forma pronta, o registro da função). */
    private writeSurface(
        st: ColliderState,
        surface: ParametricSurface,
        fn: SurfaceFunction | undefined,
    ): void {
        {
            const d = surface.data;
            const [u0, u1, v0, v1] = d.domain;
            const record =
                fn === undefined ? undefined : this.pools.poolSlotOf(fn.record.name, st.id);
            this.pools.writeNow(
                this.work.work,
                st.surfaceParamsId,
                SurfaceParamsSchema.pack({
                    nu: st.shape.nu,
                    nv: st.shape.nv,
                    record_slot: record ?? 0,
                    preset: SURFACE_PRESET_INDEX[d.preset],
                    u0,
                    u1,
                    v0,
                    v1,
                    h_u: Math.abs(u1 - u0) * 1e-3,
                    h_v: Math.abs(v1 - v0) * 1e-3,
                    diff_first: 0,
                    preset_a: [
                        d.params[0] ?? 0,
                        d.params[1] ?? 0,
                        d.params[2] ?? 0,
                        d.params[3] ?? 0,
                    ],
                }),
            );
        }
    }

    /** Os parâmetros comuns das passadas da construção de um colisor (a forma, o campo, a transformação). */
    private bakeBase(
        st: ColliderState,
        collider: SurfaceCollider,
        fieldFirst: number,
        byFunction: boolean,
        worlds: Ctx['bound']['slots']['worlds'],
    ): Record<string, number> {
        const s = st.shape;
        return {
            nu: s.nu,
            nv: s.nv,
            samples: s.samples,
            tris: s.tris,
            copies: s.copies,
            mode: collider.data.mode,
            nx: collider.data.nx,
            ny: collider.data.ny,
            nz: collider.data.nz,
            cells: s.cells,
            band: collider.data.band,
            field_first: fieldFirst,
            copy_stride: collider.data.copy_stride,
            transform_slot:
                (byFunction
                    ? worlds?.slotOf(st.id)
                    : this.pools.poolSlotOf(Transform.schema.name, st.id)) ?? NONE,
            use_world_pool: byFunction ? 1 : 0,
            pass_step: 0,
            parity: 0,
            margin: collider.data.margin,
            animated: st.animated ? 1 : 0,
            contact: st.contact === 'triangles' ? 1 : 0,
        };
    }

    /** Intenção de `Transform` enviada: reconstrói os colliders cujo slot está nas faixas escritas. */
    private transformsWritten(
        poolKey: string,
        ranges: readonly (readonly [number, number])[],
    ): void {
        for (const st of this.states.values()) {
            const slot = this.pools.poolSlotOf(poolKey, st.id);
            if (slot === undefined) continue;
            if (ranges.some(([first, count]) => slot >= first && slot < first + count)) {
                if (st.shape.build === 'mesh') st.moved = true;
                else st.stale = true;
            }
        }
        // O dono de um colisor de níveis mudou de lugar: o cabeçalho é regravado.
        for (const [id, st] of this.leveled) {
            const slot = this.pools.poolSlotOf(poolKey, id);
            if (slot === undefined) continue;
            if (ranges.some(([first, count]) => slot >= first && slot < first + count))
                st.pending = LEVELED_FRAMES;
        }
    }

    /** Estado do colisor: o rascunho e os parâmetros como descritores do trabalho (a C2 aloca na hora). */
    private createState(id: EntityId, shape: Shape): ColliderState {
        const name = (n: string): string => `scb_${n}:${id}:${shape.key}`;
        const surfaceParamsId = name('surface_params');
        const sizes: readonly (readonly [string, number])[] = [
            ['points', shape.copies * shape.samples * 32],
            ['bounds', shape.copies * 32],
            ['cells', shape.copies * shape.cells * 4],
            ['ids', shape.mode === 'distance' ? shape.copies * 2 * shape.cells * 4 : 16],
        ];
        const part: WorkPart = {
            descriptors: () => [
                {
                    id: surfaceParamsId,
                    role: 'uniform',
                    schema: SurfaceParamsSchema,
                    upload: 'never',
                },
                ...sizes.map(([n, bytes]) => wordBuffer(name(n), Math.max(16, bytes))),
            ],
        };
        this.work.work.use(part);
        const bake = new PerStepUniforms(this.work, {
            id: name('bake'),
            schema: SurfaceBakeParamsSchema,
        });
        bake.reserve(2 + shape.jfa.length);
        const own = (id: string): StorageBufferSpec =>
            this.pools.bufferOf(this.work.work, id) as StorageBufferSpec;
        return {
            id,
            shape,
            part,
            surfaceParamsId,
            surfaceParams: own(surfaceParamsId) as unknown as UniformBufferSpec,
            bake,
            points: own(name('points')),
            bounds: own(name('bounds')),
            cells: own(name('cells')),
            ids: own(name('ids')),
            stale: true,
            moved: false,
            copies: 0,
            animated: false,
            triangles: false,
            contact: 'field',
            source: undefined,
        };
    }

    /**
     * Liga e prepara a passada que reúne os triângulos da geometria de grafo do colisor de malha (spec 049): os vértices
     * (a fatia atual da série), os índices e o registro indireto da geometria, e os vértices do colisor como saída. Sem
     * os buffers ainda alocados, tenta de novo no próximo quadro.
     */
    private prepareGather(ctx: Ctx, st: ColliderState, mesh: MeshCollider): void {
        const geometry = mesh.source!;
        const out = this.pools.bufferOf(mesh, 'triangles');
        const vertices = sourceOfDescriptor(this.pools, geometry, 'vertices');
        const indices = this.pools.bufferOf(geometry, 'indices');
        const indirect = this.pools.bufferOf(geometry, 'indirect');
        if (
            out === undefined
            || vertices === undefined
            || indices === undefined
            || indirect === undefined
        ) {
            this.dirty = true;
            return;
        }
        const pid = gatherId(st.id);
        ctx.bind(
            prefixed(pid, [
                [B.bake, st.bake.source()],
                [meshSourceResources.out, out as StorageBufferSpec],
                [meshSourceResources.vertices, vertices as BindingSource],
                [meshSourceResources.indices, indices as BindingSource],
                [meshSourceResources.indirect, indirect as BindingSource],
            ]),
        );
        ctx.prepare({
            id: pid,
            role: 'compute',
            shader: surfaceColliderMeshGather,
            entryPoints: ['scb_mesh_gather_main'],
        });
    }

    /**
     * A geometria de grafo de um colisor de malha foi reescrita (spec 049): o colisor — o campo e a árvore dos triângulos
     * — é refeito na GPU, sem leitura de volta.
     */
    private graphProduced(): void {
        markGraphMeshesStale(this.states, this.pools);
        markLeveled(this.leveled, this.pools);
    }

    /**
     * Os colisores de níveis de altura (spec 050): uma cópia por colisor, ligada aos níveis dele e ao pool dos campos.
     * Sem os níveis ou o campo alocados, tenta de novo no próximo quadro.
     */
    private syncLeveled(ctx: Ctx): void {
        const { leveled, fields, worlds } = ctx.bound.slots;
        const present = new Set<EntityId>();
        for (const entry of leveled.entries) {
            const collider = entry.get(SurfaceCollider);
            if (collider.mode !== 'levels') continue;
            const id = entry.entityId;
            present.add(id);
            const levels = this.pools.bufferOf(collider, 'levels');
            const first = fields.slotOf(id);
            if (levels === undefined || levels.subkind !== 'storage' || first === undefined) {
                this.dirty = true;
                continue;
            }
            let st = this.leveled.get(id);
            if (st === undefined) {
                st = {
                    copy: new LevelsColliderCopy(this.work, String(id)),
                    geometry: entry.get(GraphGeometry),
                    pending: 0,
                };
                this.leveled.set(id, st);
            }
            st.copy.prepare(levels, fields.buffer, {
                first,
                samples: collider.data.nx,
                levels: collider.data.ny,
                worldSlot: worlds?.slotOf(id) ?? NONE,
                margin: collider.data.margin,
            });
            st.pending = LEVELED_FRAMES;
        }
        for (const [id, st] of this.leveled) {
            if (present.has(id)) continue;
            st.copy.dispose();
            this.leveled.delete(id);
        }
    }

    /** Libera as passadas da construção do colisor (a amostragem é de `pointPipelines`). */
    private releaseBuild(ctx: Ctx, st: ColliderState): void {
        for (const entry of BUILD_ENTRIES[st.shape.build]) ctx.release(buildId(st.id, entry));
        if (st.source !== undefined) ctx.release(gatherId(st.id));
    }

    /** Tira o rascunho e os parâmetros do colisor do trabalho (a C2 os libera). */
    private destroyState(st: ColliderState): void {
        this.work.work.drop(st.part);
        this.work.work.drop(st.bake);
    }
}

function buildId(id: EntityId, entry: string): string {
    return `${entry}:${id}`;
}

/** O programa que reúne os triângulos da geometria de grafo de um colisor de malha (spec 049). */
function gatherId(id: EntityId): string {
    return `scb_mesh_gather:${id}`;
}

/** As fontes ligadas só no pipeline `pid`. */
function prefixed(
    pid: string,
    sources: readonly (readonly [WgslResource, BindingSource])[],
): Map<BindingKey, BindingSource> {
    return new Map(sources.map(([resource, source]) => [{ pipeline: pid, resource }, source]));
}

/** Forma do colisor: amostragem, contagens, cópias e passos do jump flooding. */
function shapeOf(c: SurfaceCollider): Shape {
    // O colisor de malha (P2): sem grade de amostragem (`nu` = 0) — as amostras são os vértices dos triângulos.
    const mesh = c instanceof MeshCollider ? c.triangleCount : 0;
    // Na malha, `nv` leva se ela é fechada (o sinal pela paridade).
    const [nu, nv] = mesh > 0 ? [0, (c as MeshCollider).closed ? 1 : 0] : c.sampling;
    const mode = c.mode === 'distance' ? 'distance' : 'height';
    const cells = c.cellCount;
    const jfa: number[] = [];
    if (mode === 'distance') {
        const n = Math.max(c.data.nx, c.data.ny, c.data.nz);
        for (let s = 2 ** Math.ceil(Math.log2(n)) / 2; s >= 1; s /= 2) jfa.push(s);
        jfa.push(1);
    }
    return {
        key: `${mode}:${c.data.nx}x${c.data.ny}x${c.data.nz}:${nu}x${nv}:${mesh}:${c.data.copies}`,
        mode,
        build: mesh > 0 ? 'mesh' : mode,
        nu,
        nv,
        samples: mesh > 0 ? 3 * mesh : nu * nv,
        tris: mesh > 0 ? mesh : 2 * (nu - 1) * (nv - 1),
        cells,
        parityItems: (mesh > 0 ? mesh : 0) * c.data.nz,
        copies: c.data.copies,
        jfa,
    };
}

/**
 * Quadros em que a cópia dos níveis é gravada depois de uma mudança (spec 050): o grafo grava os níveis depois deste
 * estágio no quadro, e as matrizes de mundo lidas são as do quadro anterior — a mudança de um quadro chega no seguinte.
 */
const LEVELED_FRAMES = 2;

/** Um colisor de níveis de altura: a cópia, a geometria do grafo que grava os níveis e os quadros a gravar. */
interface LeveledState {
    readonly copy: LevelsColliderCopy;
    readonly geometry: GraphGeometry;
    pending: number;
}

/** Os colisores de níveis cujo grafo gravou (o quadro anterior) têm a cópia a gravar. */
function markLeveled(leveled: ReadonlyMap<EntityId, LeveledState>, pools: ResourceDirectory): void {
    for (const st of leveled.values())
        if (pools.isProduced(st.geometry, 'vertices')) st.pending = LEVELED_FRAMES;
}

/** Grava as cópias pendentes dos colisores de níveis (as que já compilaram). */
function recordLeveled(frame: Frame, leveled: ReadonlyMap<EntityId, LeveledState>): void {
    for (const st of leveled.values()) {
        if (st.pending === 0 || !st.copy.ready()) continue;
        st.copy.record(frame);
        st.pending--;
    }
}

/** Marca para refazer o colisor de cada malha cuja geometria de grafo foi reescrita (spec 049). */
function markGraphMeshesStale(
    states: ReadonlyMap<EntityId, ColliderState>,
    pools: ResourceDirectory,
): void {
    for (const st of states.values())
        if (st.source !== undefined && pools.isProduced(st.source, 'vertices')) st.stale = true;
}
