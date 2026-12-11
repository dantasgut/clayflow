import { SurfaceCollider } from '../colliders/SurfaceCollider';
import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import type {
    EngineCore,
    Frame,
    IndirectBufferSpec,
    StorageBufferSpec,
    UniformBufferSpec,
} from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    PreparedCompute,
    TransitionContext,
} from '../../../scene/flows/FlowBinding';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowEvent, FlowTransitions } from '../../../scene/flows/FlowTransitions';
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
import { Time } from '../../../scene/time/Time';
import type { World } from '../../../scene/world/World';
import { AtomicAllocCounterSchema, wordBuffer } from '../../gpu/compute/schemas';
import {
    CandidatePairCountsSchema,
    CandidatePairSchema,
    CollisionPairParamsSchema,
    NarrowphaseDispatchSchema,
} from '../schemas/broadphase';
import { Transform } from '../../scene/Transform';
import { RigidBody } from '../bodies/RigidBody';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../collision/CollisionScene';
import {
    COLLISION_INDEX_BEGIN,
    COLLISION_INDEX_PACK,
    COLLISION_TABLE,
    ShapeIndex,
} from '../collision/ShapeIndex';
import { COLLISION_PAIRS_SWEEP, COLLISION_SWEEP_KEYS, PairSweep } from '../collision/PairSweep';
import { COLLISION_PAIRS_TREE, COLLISION_TREE_BOXES, PairTree } from '../collision/PairTree';
import type { CollisionPairStructure } from '../collision/schemas';
import {
    COLLISION_PAIRS_ARGS,
    COLLISION_PAIRS_GRID,
    COLLISION_PAIRS_MARGIN,
    collisionPairResources as P,
} from '../shaders/collision';
import { GravityField } from '../forcefields/GravityField';
import { NarrowphaseParamsSchema, RBSimParamsSchema } from '../schemas/simParams';
import {
    RBBodyCorrectionSchema,
    RBBodyDeltaSchema,
    RBContactSchema,
    RBWarmEntrySchema,
} from '../schemas/simState';
import {
    lcpResources as R,
    rbBuildLcp,
    rbContactAccumulate,
    rbLcpCommit,
    rbNarrowphase,
    rbPredict,
    rbJoints,
    rbPublishPose,
    rbSolveLcp,
    rbSprings,
} from '../shaders/lcp';
import { JointConstraint } from '../constraints/JointConstraint';
import { SpringConstraint } from '../constraints/SpringConstraint';
import { PosePublishParamsSchema, RigidPoseInstanceSchema, rigidPoseRecord } from '../schemas/pose';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';

/** Contatos por par no máximo: manifold de cantos de uma caixa. */
const RB_MAX_CONTACTS_PER_PAIR = 8;
/** Contatos por corpo na capacidade padrão da lista compactada (research R19). */
const DEFAULT_MAX_CONTACTS_PER_BODY = 32;
/** Pares candidatos por corpo e por forma na capacidade padrão da broadphase (spec 007). */
const DEFAULT_MAX_PAIRS_PER_BODY = 64;
/** Fator da margem preditiva da broadphase (1: a velocidade é a do próprio substep). */
const BROADPHASE_MARGIN_SCALE = 1;
/** Folga absoluta da broadphase (m), contra arredondamento na fronteira do par. */
const BROADPHASE_SKIN = 1e-3;
/** Passos de física entre duas leituras do contador de excedente de contatos (diagnóstico, sem bloquear). */
const OVERFLOW_CHECK_FRAMES = 60;
/**
 * Quadros entre duas hierarquias novas da árvore das formas (spec 046, R4): entre elas só as caixas são reajustadas, a
 * cada passo. É a espera do estágio (uma só): a amostragem do excedente acontece a cada `OVERFLOW_CHECK_FRAMES /
 * TREE_REBUILD_FRAMES` esperas.
 */
const TREE_REBUILD_FRAMES = 10;

interface ShapePool {
    readonly poolKey: string;
    /** Id do pipeline de narrowphase da forma. */
    readonly pipeline: string;
    readonly entryPoint: string;
}

const SHAPE_POOLS: readonly ShapePool[] = [
    {
        poolKey: 'PlaneCollider',
        pipeline: 'lcp_narrowphase_plane',
        entryPoint: 'rb_narrowphase_plane_main',
    },
    {
        poolKey: 'BoxCollider',
        pipeline: 'lcp_narrowphase_box',
        entryPoint: 'rb_narrowphase_box_main',
    },
    {
        poolKey: 'SphereCollider',
        pipeline: 'lcp_narrowphase_sphere',
        entryPoint: 'rb_narrowphase_sphere_main',
    },
    // Por último: a faixa das superfícies vem depois das existentes na linha de contatos (ids de par inalterados).
    {
        poolKey: 'SurfaceCollider',
        pipeline: 'lcp_narrowphase_surface',
        entryPoint: 'rb_narrowphase_surface_main',
    },
];

/** Fontes de ligação do Flow: por recurso (todos os pipelines) ou por recurso num pipeline. */
type Sources = Map<BindingKey, BindingSource>;

/** Opções do `LCPFlow`. */
export interface LCPFlowOptions {
    /** Substeps de detecção + solve por passo de física (padrão 4). O passo vem do `Time` da cena. */
    readonly substeps?: number;
    /** Iterações do solve (Jacobi com divisão de massa) por substep (padrão 8). */
    readonly solveIters?: number;
    /**
     * Contatos por corpo na capacidade da lista compactada (padrão 32; uma caixa apoiada gera um contato por canto).
     * Capacidade = `min(corpos × colliders × 8, corpos × maxContactsPerBody, limite de binding do device / 96)`;
     * contatos acima dela são contados e avisados.
     */
    readonly maxContactsPerBody?: number;
    /**
     * Pares candidatos da broadphase por corpo e por forma (padrão 64): capacidade de cada lista = corpos ×
     * `maxPairsPerBody`; pares acima dela são contados e avisados (sem contato perdido em silêncio).
     */
    readonly maxPairsPerBody?: number;
}

/** Slots do LCP. */
export interface LCPSlots extends SlotMap {
    /** Pool de corpos do `bodyType` do registro. */
    readonly bodies: BodiesSlot;
    /** Relógio da cena (passos fixos do quadro). */
    readonly time: SingletonSlot<false>;
    /** Campo de gravidade (opcional; padrão `[0, −9,81, 0]`). */
    readonly gravity: SingletonSlot<true>;
    /** As molas e as juntas entre corpos rígidos (P4; opcionais). */
    readonly springs: PoolSlot<true>;
    readonly joints: PoolSlot<true>;
    /** Pools de colliders e de corpos rígidos (cada um presente ou não). */
    readonly colliderPools: PoolsSlot;
    /** Entidades com collider (donos dos registros nos pools de collider). */
    readonly collision: SingletonSlot<false>;
    /**
     * Corpos com `Transform`: registro `RigidPose` (slot do corpo e do `Transform`), lista dos vivos e posse da GPU
     * sobre o `Transform` — a pose é publicada na GPU (spec 007).
     */
    readonly poses: EntitiesSlot;
    /**
     * O espaço de trabalho do solver (spec 039): parâmetros, contatos, warm start, buffers por corpo, broadphase e grade
     * hash.
     */
    readonly work: WorkSlot<LCPWork>;
}

/** Resource de trabalho do `LCPFlow` (spec 039). */
class LCPWork extends FlowWork {
    static readonly schema = new StructSchema('LCPWork', {});
}

function slotsOf(bodiesPoolKey: string, work: LCPWork): LCPSlots {
    return {
        bodies: slot.bodies(),
        time: slot.singleton(Time.schema),
        gravity: slot.singleton(GravityField.schema, { optional: true }),
        springs: slot.pool(SpringConstraint.schema.name, { optional: true }),
        joints: slot.pool(JointConstraint.schema.name, { optional: true }),
        colliderPools: slot.pools([...COLLIDER_POOL_KEYS, bodiesPoolKey]),
        // O índice das formas: o solver o grava a cada passo (a pose predita do passo) e lê dele os pares.
        collision: slot.singleton(CollisionScene.schema, {
            access: 'write',
            descriptors: ['index'],
        }),
        poses: POSES_SLOT,
        work: slot.work(() => work),
    };
}

/** O mesmo conjunto (e dono) em todas as instâncias: registro, lista e posse são da cena, não da instância. */
const POSES_SLOT = slot.entities({
    all: [RigidBody, Transform],
    record: rigidPoseRecord,
    groups: { schema: RigidPoseInstanceSchema, key: () => 'poses', instance: 'record' },
    owns: [[Transform, 'transform']],
});

type Ctx = TransitionContext<LCPSlots>;

/** As molas e as juntas (P4): preparadas só com os pools delas na cena. */
const SPRINGS: PipelineDescriptor = {
    id: 'lcp_springs',
    role: 'compute',
    shader: rbSprings,
    entryPoints: ['rb_springs_main'],
};
const JOINTS: PipelineDescriptor = {
    id: 'lcp_joints',
    role: 'compute',
    shader: rbJoints,
    entryPoints: ['rb_joints_main'],
};

/** Contagens do quadro decididas em `framePrepare`. */
interface FrameWork {
    readonly bodyCount: number;
    readonly totalCol: number;
    readonly poolCounts: ReadonlyMap<string, number>;
    /** Formas de caixa finita (caixas, esferas): as que formam pares. */
    readonly boxCount: number;
    readonly sphereCount: number;
    /** Formas do índice (todas: os planos e as superfícies também têm linha na tabela). */
    readonly shapes: number;
}

/**
 * O estado do estágio: simulando (`running`) ou à espera da leitura de volta do contador de excedente (`reading`).
 * Muda só pela tabela de transições (`timerElapsed`, `readDelivered`).
 */
type LcpState = 'running' | 'reading';

/**
 * LCPFlow — solver de RigidBody via LCP (Linear Complementarity Problem) com 4 fases canônicas: DetectContacts →
 * AssembleA → SolvePGS×K → Apply. O quadro executa `time.steps` passos de `time.stepDt`; cada passo faz predict,
 * `substeps` iterações de detecção + solve e commit, cada iteração com a sua região de parâmetros
 * (`PerStepUniforms`, offset dinâmico). Etapas:
 *
 *   1. `rb_predict`        — integra gravidade + damping em `pos_pred`/`rot_pred`/`vel`
 *   2. narrowphase × N     — uma variante por pool de Collider (Plane/Box/Sphere/Mesh)
 *   3. `rb_build_lcp`      — preenche bias `b_vec` + diagonais Delassus por contato (massas divididas)
 *   4. `rb_solve_lcp`      — warm start + K iterações Jacobi com divisão de massa, paralelas por contato e por
 *                            corpo (research R19)
 *   5. `rb_contact_accumulate` + `rb_lcp_commit` — correção posicional por corpo; velocidades e pose
 *
 * Modelo de slots: o pool de corpos, o `Time`, o `GravityField` (opcional), os pools de collider e a cena de
 * colisão (`CollisionScene`, spec 046: os mapas de dono, as contagens e a lista dos grandes). O espaço de trabalho — parâmetros por iteração, lista de contatos e tabela de warm start (pela capacidade),
 * buffers por corpo, broadphase, parâmetros de narrowphase por forma — é do Resource de trabalho
 * (`LCPWork`, spec 039): redimensionado e religado em transições (`framePrepare`, pools realocados, colliders), nunca no
 * `dispatch`. Os proxies da broadphase (caixas seguidas das esferas, de dois pools de collider) ficam no trabalho pela
 * capacidade: não são de um pool só, então não cabem como descritor de uma entidade.
 *
 * Ao fim do quadro, `rb_publish_pose` copia na GPU a pose (posição e rotação normalizada) de cada corpo para o
 * `Transform` da entidade (registro `RigidPose` mantido pela C2; o `Transform` é de posse da GPU), e o estágio de
 * transformação compõe a matriz no mesmo quadro — nenhuma leitura de volta (spec 007). A escala do `Transform` é do
 * desenvolvedor e não é tocada. Quem precisa da pose na CPU usa a leitura sob demanda da C2. O contador de excedente
 * de contatos é lido a cada `OVERFLOW_CHECK_FRAMES` passos pela leitura sob demanda da C2, sem bloquear.
 */
export class LCPFlow extends Flow<LCPSlots, LcpState> {
    readonly type = 'LCPFlow';
    private springsPrepared = false;
    private jointsPrepared = false;
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        ...COLLIDER_POOL_KEYS.map((key) => use.pool(key)),
        use.pool(SurfaceCollider.cellSchema.name),
    ];
    readonly slots: LCPSlots;
    override readonly pipelines: readonly PipelineDescriptor[];
    protected readonly initialState = 'running' as const;
    protected readonly transitions: FlowTransitions<LcpState, TransitionContext<LCPSlots>>;

    private readonly core: EngineCore;
    private readonly resources: ResourceDirectory;
    private readonly lcpWork: WorkContext;
    private readonly world: World;
    private readonly bodiesPoolKey: string;
    /** A revisão da cena de colisão já vista. */
    private seenCollision = -1;
    /** O mapa de donos ligado a cada narrowphase (religado quando a C2 o troca). */
    private readonly boundOwners = new Map<string, unknown>();
    private readonly substeps: number;
    private readonly solveIters: number;
    private readonly maxContactsPerBody: number;
    private readonly maxPairsPerBody: number;
    /** A montagem do índice das formas a cada passo: a tabela e, com muitas formas, a grade (spec 046). */
    private readonly index: ShapeIndex;
    /** O buffer do índice e a revisão da cena de colisão para os quais a montagem está preparada. */
    private indexTarget: StorageBufferSpec | undefined;
    private indexRevision = -1;
    private indexSteps = 0;
    private packPrepared = false;
    /** A varredura e poda (spec 046, R4): as listas e a ordenação, quando a cena a escolhe. */
    private readonly sweep: PairSweep;
    private sweepPrepared = false;
    /** A árvore de volumes das formas (spec 046, R4), quando a cena a escolhe. */
    private readonly tree: PairTree;
    private treePrepared = false;
    /** Quadros de espera desde a última amostragem do excedente. */
    private waits = 0;
    /** A estrutura de que os pares saem neste quadro (a da cena de colisão). */
    private structure: CollisionPairStructure = 'grid';
    /** A estrutura gravada por último (a escolhida só vale com os programas dela prontos; antes, o índice). */
    private recorded: CollisionPairStructure = 'grid';
    /** O offset dinâmico dos parâmetros da montagem (uma região). */
    private indexParams: number[] = [0];
    private pairCapacity = 0;
    private writtenBroadphase = '';

    /** Região por passo (predict/commit) + uma por substep, ligadas por offset dinâmico. */
    private readonly params: PerStepUniforms;
    private contactsCapacity = 0;
    /** Capacidade da tabela de warm start por par (hash; potência de 2). */
    private warmCapacity = 0;
    /** Pool de corpos ou de collider recriado: contatos refeitos do zero no próximo `framePrepare`. */
    private contactsStale = false;
    /** A tabela de warm start é zerada no próximo quadro gravado (os slots dos corpos mudaram). */
    private clearWarm = false;
    /** Capacidade dos buffers por corpo (correção posicional, Δv/Δω do solve, contatos por corpo no substep). */
    private bodyCapacity = 0;
    /** As contagens com que os parâmetros foram escritos (refeitas por evento) e os passos do quadro. */
    private work: FrameWork | null = null;
    private steps = 0;
    /**
     * As contagens, as capacidades e os parâmetros esperam ser refeitos: só um evento os marca (os slots, os colliders,
     * um pool realocado, a gravidade enviada) — e o que o motor não avisa, visto por comparação (a contagem dos corpos,
     * o passo e o teto de passos do relógio).
     */
    private paramsDirty = true;
    private seenBodies = -1;
    private seenStepDt = -1;
    private seenSteps = -1;
    private readonly stopListening: () => void;

    /** Registros vivos a publicar neste quadro (0 = nada). */
    private publishCount = 0;
    private overflowWarned = false;
    /** O início e o tamanho da lista de poses escritos nos parâmetros da publicação. */
    private publishedFirst = -1;
    private publishedCount = -1;

    constructor(ctx: FlowContext, options: LCPFlowOptions = {}) {
        super();
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof GravityField) this.paramsDirty = true;
        });
        this.core = ctx.core;
        this.world = ctx.world;
        this.bodiesPoolKey = ctx.bodyType ?? LCPSchema.name;
        this.substeps = Math.max(1, options.substeps ?? 4);
        this.solveIters = Math.max(1, options.solveIters ?? 8);
        this.maxContactsPerBody = Math.max(
            1,
            options.maxContactsPerBody ?? DEFAULT_MAX_CONTACTS_PER_BODY,
        );
        this.maxPairsPerBody = Math.max(1, options.maxPairsPerBody ?? DEFAULT_MAX_PAIRS_PER_BODY);
        const work = new LCPWork();
        this.resources = ctx.resources;
        this.lcpWork = { core: ctx.core, resources: ctx.resources, work };
        this.slots = slotsOf(this.bodiesPoolKey, work);
        // Os buffers do solver pelas capacidades atuais (contatos, corpos, proxies, pares), os parâmetros e contadores.
        work.use({ descriptors: () => this.descriptors() });
        // Só pares saem deste índice: a ordem dos itens na célula não importa.
        this.index = new ShapeIndex(this.lcpWork, { label: 'LCPFlow', sweep: false, sort: false });
        this.sweep = new PairSweep(this.lcpWork, 'LCPFlow');
        this.tree = new PairTree(this.lcpWork, 'LCPFlow');
        this.params = new PerStepUniforms(this.lcpWork, {
            id: 'lcp_sim_params',
            schema: RBSimParamsSchema,
        });
        this.params.reserve(this.substeps + 1);
        this.ensureContacts(1, 1);
        this.ensureBodyBuffers(1);
        this.ensurePairs(1);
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
            compute('lcp_predict', rbPredict, 'rb_predict_main'),
            compute('lcp_gravity', rbPredict, 'rb_apply_gravity_main'),
            ...SHAPE_POOLS.map((s) => compute(s.pipeline, rbNarrowphase, s.entryPoint)),
            compute('lcp_build', rbBuildLcp, 'rb_build_lcp'),
            compute('lcp_warm_apply', rbSolveLcp, 'rb_warm_apply_main'),
            compute('lcp_solve_contacts', rbSolveLcp, 'rb_solve_contacts_main'),
            compute('lcp_apply_delta', rbSolveLcp, 'rb_apply_body_delta_main'),
            compute('lcp_warm_store', rbSolveLcp, 'rb_warm_store_main'),
            compute('lcp_accumulate', rbContactAccumulate, 'rb_contact_accumulate_main'),
            compute('lcp_commit', rbLcpCommit, 'rb_lcp_commit_main'),
            // A fase larga das formas (spec 046): a tabela a cada passo e os pares a cada substep.
            COLLISION_INDEX_BEGIN,
            COLLISION_TABLE,
            COLLISION_PAIRS_MARGIN,
            COLLISION_PAIRS_GRID,
            COLLISION_PAIRS_ARGS,
            {
                id: 'lcp_publish_pose',
                role: 'compute',
                shader: rbPublishPose,
                entryPoints: ['rb_publish_pose_main'],
            },
        ];
        const colliders = {
            run: (_e: unknown, c: Ctx) => {
                this.syncColliders(c);
                this.paramsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                // O trabalho já está na cena: as fontes privadas ligam ao que a C2 alocou.
                slotsResolved: {
                    to: 'running',
                    run: (_e, c) => {
                        // A amostragem do contador de excedente: a primeira espera.
                        c.timer(TREE_REBUILD_FRAMES);
                        c.bind(
                            new Map<BindingKey, BindingSource>([
                                ...this.privateSources(),
                                ...this.contactSources(),
                                ...this.bodySources(),
                                ...this.broadphaseSources(),
                            ]),
                        );
                        this.syncColliders(c);
                        this.paramsDirty = true;
                    },
                },
                slotChanged: colliders,
                // Entidades com collider entram/saem em massa: só marca; a reconstrução é uma por quadro (framePrepare).
                entitiesChanged: {
                    run: () => {
                        this.paramsDirty = true;
                    },
                },
                poolReallocated: {
                    run: (e, c) => {
                        this.onPoolReallocated(e, c);
                        this.paramsDirty = true;
                    },
                },
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    run: (_e, c) => {
                        this.syncColliders(c);
                        this.prepareLinks(c);
                        this.prepareFrame(c);
                    },
                },
            },
            // A amostragem do excedente (diagnóstico): vencida a espera, o contador de contatos e as contagens de pares
            // são lidos de volta (o valor do último quadro enviado); chegados os dois, a espera seguinte.
            running: {
                timerElapsed: {
                    route: (_e, c) => {
                        // A cada espera, a hierarquia da árvore das formas é refeita; a cada
                        // `OVERFLOW_CHECK_FRAMES`, a amostragem do excedente.
                        this.tree.restale();
                        this.waits += TREE_REBUILD_FRAMES;
                        if (this.waits < OVERFLOW_CHECK_FRAMES) {
                            c.timer(TREE_REBUILD_FRAMES);
                            return 'running';
                        }
                        this.waits = 0;
                        const work = this.lcpWork.work;
                        c.read(work, 'lcp_contact_counter');
                        c.read(work, 'lcp_pair_counts');
                        return 'reading';
                    },
                },
                readDelivered: 'ignore',
            },
            reading: {
                timerElapsed: 'ignore',
                readDelivered: {
                    route: (e, c) => {
                        if (e.type !== 'readDelivered') return 'reading';
                        if (e.descId === 'lcp_contact_counter') {
                            if (e.record !== undefined)
                                this.reportContactOverflow(
                                    Number(e.record.count ?? 0),
                                    Number(e.record.overflow ?? 0),
                                );
                            return 'reading';
                        }
                        if (e.record !== undefined)
                            this.reportPairOverflow(Number(e.record.overflow ?? 0));
                        c.timer(TREE_REBUILD_FRAMES);
                        return 'running';
                    },
                },
            },
        };
    }

    /**
     * Lista compactada de contatos do último substep gravado, o seu contador `{ count, overflow }` e as contagens de
     * pares candidatos da broadphase (diagnóstico: smokes comparam o conjunto de contatos entre versões da narrowphase
     * e medem os pares testados). `contacts` é `null` até o
     * primeiro quadro com corpos.
     */
    /** Os descritores do solver no trabalho, pelas capacidades atuais (spec 039). */
    private descriptors(): GPUDescriptor[] {
        const uniform = (id: string, schema: StructSchema): GPUDescriptor => ({
            id,
            role: 'uniform',
            schema,
            upload: 'never',
        });
        const typed = (id: string, schema: StructSchema, count: number): GPUDescriptor => ({
            id,
            role: 'storage-rw',
            schema,
            upload: 'never',
            count,
        });
        const out: GPUDescriptor[] = [
            uniform('lcp_pair_params', CollisionPairParamsSchema),
            uniform('lcp_publish_params', PosePublishParamsSchema),
            ...SHAPE_POOLS.map((shape) =>
                uniform(npParamsId(shape.poolKey), NarrowphaseParamsSchema),
            ),
            {
                id: 'lcp_pair_counts',
                role: 'storage-rw',
                schema: CandidatePairCountsSchema,
                upload: 'never',
            },
            {
                id: 'lcp_contact_counter',
                role: 'storage-rw',
                schema: AtomicAllocCounterSchema,
                upload: 'never',
            },
            {
                id: 'lcp_np_args',
                role: 'indirect',
                schema: NarrowphaseDispatchSchema,
                upload: 'never',
            },
        ];
        if (this.contactsCapacity > 0)
            out.push(
                typed('lcp_contacts', RBContactSchema, this.contactsCapacity),
                wordBuffer('lcp_bvec', Math.max(16, this.contactsCapacity * 4)),
                typed('lcp_warm', RBWarmEntrySchema, 2 * this.warmCapacity),
            );
        if (this.bodyCapacity > 0)
            out.push(
                typed('lcp_body_contact', RBBodyCorrectionSchema, this.bodyCapacity),
                typed('lcp_body_delta', RBBodyDeltaSchema, this.bodyCapacity),
                wordBuffer('lcp_body_split', this.bodyCapacity * 4),
            );
        if (this.pairCapacity > 0)
            out.push(
                typed('lcp_box_pairs', CandidatePairSchema, this.pairCapacity),
                typed('lcp_sphere_pairs', CandidatePairSchema, this.pairCapacity),
            );
        return out;
    }

    /** O buffer que a C2 alocou para o descritor `id` do trabalho. */
    private own<T>(id: string): T {
        return this.resources.bufferOf(this.lcpWork.work, id) as T;
    }

    private get pairParams(): UniformBufferSpec {
        return this.own('lcp_pair_params');
    }
    private get publishParams(): UniformBufferSpec {
        return this.own('lcp_publish_params');
    }
    /** Contagens de pares candidatos da broadphase (`CandidatePairCounts`). */
    private get pairCounts(): StorageBufferSpec {
        return this.own('lcp_pair_counts');
    }
    /** Contador `{ count, overflow }` da lista compactada — zerado antes de cada substep. */
    private get counter(): StorageBufferSpec {
        return this.own('lcp_contact_counter');
    }
    private get npArgs(): IndirectBufferSpec {
        return this.own('lcp_np_args');
    }
    private get contacts(): StorageBufferSpec {
        return this.own('lcp_contacts');
    }
    private get bVec(): StorageBufferSpec {
        return this.own('lcp_bvec');
    }
    /** Tabela de warm start por par (duas regiões, pela paridade do carimbo). */
    private get warm(): StorageBufferSpec {
        return this.own('lcp_warm');
    }
    private get bodyCorrection(): StorageBufferSpec {
        return this.own('lcp_body_contact');
    }
    private get bodyDelta(): StorageBufferSpec {
        return this.own('lcp_body_delta');
    }
    private get bodySplit(): StorageBufferSpec {
        return this.own('lcp_body_split');
    }
    private get boxPairs(): StorageBufferSpec {
        return this.own('lcp_box_pairs');
    }
    private get spherePairs(): StorageBufferSpec {
        return this.own('lcp_sphere_pairs');
    }

    /** Fontes privadas fixas: parâmetros, contadores, publicação, broadphase e os parâmetros de narrowphase por forma. */
    private privateSources(): Sources {
        const sources: Sources = new Map<BindingKey, BindingSource>([
            [R.params, this.params.source()],
            [R.counterAlloc, this.counter],
            [R.counter, this.counter],
            [R.publish, this.publishParams],
            [P.params, this.pairParams],
            [P.counts, this.pairCounts],
            [R.pairCountsRead, this.pairCounts],
            [P.args, { kind: 'buffer', buffer: this.npArgs }],
        ]);
        for (const shape of SHAPE_POOLS)
            sources.set(
                { pipeline: shape.pipeline, resource: R.npParams },
                this.own<UniformBufferSpec>(npParamsId(shape.poolKey)),
            );
        return sources;
    }

    contactBuffers(): {
        /** Contatos do último substep (`RBContact`), ou `null` antes da primeira alocação. */
        readonly contacts: StorageBufferSpec | null;
        /** Contador de contatos reservados (`AtomicAllocCounter`). */
        readonly counter: StorageBufferSpec;
        /** Contatos que cabem no buffer. */
        readonly capacity: number;
        /** Bytes por contato (stride do struct `RBContact`). */
        readonly recordBytes: number;
        /** Contagens de pares candidatos do último substep (`CandidatePairCounts`: caixas, esferas, excedente). */
        readonly pairCounts: StorageBufferSpec;
        /** Os pares candidatos do último substep por tipo da segunda forma (`CandidatePair`: corpo, slot da forma). */
        readonly boxPairs: StorageBufferSpec;
        readonly spherePairs: StorageBufferSpec;
        /** Pares que cabem em cada lista. */
        readonly pairCapacity: number;
        /** A estrutura de que os pares saíram na última gravação (a escolhida, com os programas dela prontos). */
        readonly pairStructure: CollisionPairStructure;
    } {
        return {
            contacts:
                (this.resources.bufferOf(this.lcpWork.work, 'lcp_contacts') as
                    | StorageBufferSpec
                    | undefined) ?? null,
            counter: this.counter,
            capacity: this.contactsCapacity,
            recordBytes: RBContactSchema.stride,
            pairCounts: this.pairCounts,
            boxPairs: this.boxPairs,
            spherePairs: this.spherePairs,
            pairCapacity: this.pairCapacity,
            pairStructure: this.recorded,
        };
    }

    /**
     * Capacidade da lista compactada de contatos (research R19): no máximo 8 contatos por par (cantos),
     * `maxContactsPerBody` por corpo e o que cabe num binding de storage do device.
     */
    contactCapacity(bodyCount: number, totalCol: number): number {
        const maxBinding =
            this.core.capabilities().limits.maxStorageBufferBindingSize ?? 134_217_728;
        return Math.max(
            1,
            Math.min(
                bodyCount * totalCol * RB_MAX_CONTACTS_PER_PAIR,
                bodyCount * this.maxContactsPerBody,
                Math.floor(maxBinding / RBContactSchema.stride),
            ),
        );
    }

    /**
     * Grava os passos do quadro (as contagens e as capacidades refeitas por evento; os carimbos pelo relógio da cena).
     */
    dispatch(frame: Frame, bound: BoundFlow<LCPSlots>): void {
        const work = this.work;
        if (work === null || this.steps === 0 || work.bodyCount === 0) return;
        // O carimbo do primeiro substep do quadro, como o kernel o tira do relógio (`rb_contact_stamp`).
        const firstStep = (bound.slots.time.resource as Time).data.stepCount;
        const { bodyCount, totalCol } = work;
        const perStep = this.substeps + 1;
        const predict = bound.compute('lcp_predict');
        const gravity = bound.compute('lcp_gravity');
        const build = bound.compute('lcp_build');
        const warmApply = bound.compute('lcp_warm_apply');
        const solveContacts = bound.compute('lcp_solve_contacts');
        const applyDelta = bound.compute('lcp_apply_delta');
        const warmStore = bound.compute('lcp_warm_store');
        const accumulate = bound.compute('lcp_accumulate');
        const commit = bound.compute('lcp_commit');
        const run = (
            label: string,
            p: PreparedCompute,
            offset: number[],
            invocations: number,
        ): void => {
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind, { draw: offset });
                pass.dispatch.invocations(invocations, WORKGROUP_SIZE.value);
            });
        };
        const runIndirect = (
            label: string,
            p: PreparedCompute,
            offset: number[],
            argsOffset: number,
        ): void => {
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind, { draw: offset });
                pass.dispatch.workgroupsIndirect(this.npArgs, argsOffset);
            });
        };
        // As molas e as juntas: o pipeline de cada uma, se o pool tem alguma e o kernel está pronto.
        const linked = (id: string, count: number): PreparedCompute | undefined => {
            const p = bound.pipelines.get(id);
            return count > 0 && p?.role === 'compute' && p.ready ? p : undefined;
        };
        const springs = linked(SPRINGS.id, bound.slots.springs?.count ?? 0);
        const joints = linked(JOINTS.id, bound.slots.joints?.count ?? 0);
        const link = (label: string, p: PreparedCompute | undefined, offset: number[]): void => {
            if (p === undefined) return;
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind, { draw: offset });
                pass.dispatch.workgroups(1);
            });
        };
        const { boxCount, sphereCount, shapes } = work;
        const tableBegin = bound.compute(COLLISION_INDEX_BEGIN.id);
        const table = bound.compute(COLLISION_TABLE.id);
        const pairs = bound.compute(COLLISION_PAIRS_GRID.id);
        const pairArgs = bound.compute(COLLISION_PAIRS_ARGS.id);
        const pairMargin = bound.compute(COLLISION_PAIRS_MARGIN.id);
        const indexParams = this.indexParams;
        // A passagem da grade ao índice: só na grade, com o programa pronto.
        const packed = bound.pipelines.get(COLLISION_INDEX_PACK.id);
        const pack =
            this.index.gridded && packed?.role === 'compute' && packed.ready ? packed : undefined;
        const cells = this.index.table;
        // Os programas da estrutura dos pares em vigor (prontos; senão, os pares saem do índice das formas).
        const ready = (id: string): PreparedCompute | undefined => {
            const p = bound.pipelines.get(id);
            return p?.role === 'compute' && p.ready ? p : undefined;
        };
        const swept = this.structure === 'sweep';
        const sweepKeys = swept ? ready(COLLISION_SWEEP_KEYS.id) : undefined;
        const sweepPairs = sweepKeys === undefined ? undefined : ready(COLLISION_PAIRS_SWEEP.id);
        const treed = this.structure === 'tree';
        const treeBoxes =
            treed && ready(COLLISION_PAIRS_TREE.id) !== undefined
                ? ready(COLLISION_TREE_BOXES.id)
                : undefined;
        const treePairs = treeBoxes === undefined ? undefined : ready(COLLISION_PAIRS_TREE.id);
        this.recorded =
            sweepPairs !== undefined ? 'sweep' : treePairs !== undefined ? 'tree' : 'grid';
        const warmRegionBytes = this.warmCapacity * RBWarmEntrySchema.stride;
        // Slots dos corpos mudaram (pool realocado): o warm start recomeça do zero.
        if (this.clearWarm) {
            frame.clear(this.warm);
            this.clearWarm = false;
        }
        for (let step = 0; step < this.steps; step++) {
            const stepOffset = [this.params.offset(step * perStep)];
            // Predict 1× por passo: damping, giroscópico e pose predita.
            run('LCPFlow.predict', predict, stepOffset, bodyCount);
            // A tabela de formas (e a grade, com muitas) 1× por passo: a pose predita é a do passo inteiro; os pares, em
            // cada substep.
            if (boxCount + sphereCount > 0) {
                frame.compute('LCPFlow.shapes', (pass) => {
                    pass.bind.setPipeline(tableBegin.spec);
                    tableBegin.bindTo(pass.bind, { draw: indexParams });
                    pass.dispatch.workgroups(1);
                    pass.bind.setPipeline(table.spec);
                    table.bindTo(pass.bind, { draw: indexParams });
                    pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
                });
                if (pack !== undefined)
                    this.index.grid.record(frame, undefined, (pass) => {
                        pass.marker('LCPFlow.shapesPack');
                        pass.bind.setPipeline(pack.spec);
                        pack.bindTo(pass.bind, { draw: indexParams });
                        pass.dispatch.invocations(cells, WORKGROUP_SIZE.value);
                    });
                if (sweepKeys !== undefined) {
                    // A varredura e poda: a chave de cada forma no eixo e a ordenação delas, 1× por passo.
                    frame.compute('LCPFlow.sweepKeys', (pass) => {
                        pass.bind.setPipeline(sweepKeys.spec);
                        sweepKeys.bindTo(pass.bind);
                        pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
                        this.sweep.sort(frame, shapes, pass);
                    });
                }
                if (treeBoxes !== undefined) {
                    // A árvore: as caixas das formas e, no mesmo passe, a construção, 1× por passo.
                    this.tree.clear(frame);
                    frame.compute('LCPFlow.tree', (pass) => {
                        pass.bind.setPipeline(treeBoxes.spec);
                        treeBoxes.bindTo(pass.bind, { draw: this.tree.draw });
                        pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
                        this.tree.build(frame, pass, shapes);
                    });
                }
            }
            // Substeps: gravidade (g · dtSub), detecção de contato e solve — predict e commit ficam fora.
            for (let k = 0; k < this.substeps; k++) {
                const subOffset = [this.params.offset(step * perStep + 1 + k)];
                run('LCPFlow.gravity', gravity, subOffset, bodyCount);
                // As molas e as juntas (P4), uma a uma numa invocação cada: a força das molas e a restrição das juntas
                // entram na velocidade antes dos contatos do substep.
                link('LCPFlow.springs', springs, subOffset);
                link('LCPFlow.joints', joints, subOffset);
                if (totalCol === 0) continue;
                // Lista compactada, contatos por corpo e somas do solve recomeçam a cada substep; a região da
                // tabela de warm start que este substep grava é zerada (no fluxo de comandos).
                const stamp = (Math.imul(firstStep + step, this.substeps) + k + 1) >>> 0;
                frame.clear(this.counter);
                frame.clear(this.bodySplit);
                frame.clear(this.bodyDelta);
                frame.clear(this.warm, (stamp & 1) * warmRegionBytes, warmRegionBytes);
                // Pares candidatos com a velocidade deste substep (a mesma da profundidade preditiva da narrowphase).
                if (boxCount + sphereCount > 0) {
                    frame.clear(this.pairCounts);
                    frame.compute('LCPFlow.pairs', (pass) => {
                        if (treePairs !== undefined) {
                            pass.bind.setPipeline(treePairs.spec);
                            treePairs.bindTo(pass.bind);
                        } else {
                            // A maior margem de movimento do subpasso, antes dos pares pelo índice ou pela varredura.
                            pass.bind.setPipeline(pairMargin.spec);
                            pairMargin.bindTo(pass.bind);
                            pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
                            const by = sweepPairs ?? pairs;
                            pass.bind.setPipeline(by.spec);
                            by.bindTo(pass.bind);
                        }
                        pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
                        pass.bind.setPipeline(pairArgs.spec);
                        pairArgs.bindTo(pass.bind);
                        pass.dispatch.workgroups(1);
                    });
                }
                // Fase 1 — DetectContacts: planos contra todos os corpos; caixas e esferas pelos pares candidatos
                // (despacho indireto); malha não gera contato (P2).
                const planes = work.poolCounts.get('PlaneCollider') ?? 0;
                if (planes > 0)
                    run(
                        'LCPFlow.narrowphase.PlaneCollider',
                        bound.compute('lcp_narrowphase_plane'),
                        subOffset,
                        bodyCount * planes,
                    );
                if (boxCount > 0)
                    runIndirect(
                        'LCPFlow.narrowphase.BoxCollider',
                        bound.compute('lcp_narrowphase_box'),
                        subOffset,
                        NarrowphaseDispatchSchema.offsetOf('box_x'),
                    );
                if (sphereCount > 0)
                    runIndirect(
                        'LCPFlow.narrowphase.SphereCollider',
                        bound.compute('lcp_narrowphase_sphere'),
                        subOffset,
                        NarrowphaseDispatchSchema.offsetOf('sphere_x'),
                    );
                // Superfícies (spec 010): contra todos os corpos, como os planos.
                const surfaces = work.poolCounts.get('SurfaceCollider') ?? 0;
                if (surfaces > 0)
                    run(
                        'LCPFlow.narrowphase.SurfaceCollider',
                        bound.compute('lcp_narrowphase_surface'),
                        subOffset,
                        bodyCount * surfaces,
                    );
                // Fase 2 — AssembleA
                run('LCPFlow.buildLcp', build, subOffset, this.contactsCapacity);
                // Fase 3 — warm start + K iterações Jacobi (contatos em paralelo, depois corpos em paralelo)
                run('LCPFlow.warmApply', warmApply, subOffset, this.contactsCapacity);
                run('LCPFlow.applyDelta', applyDelta, subOffset, bodyCount);
                for (let it = 0; it < this.solveIters; it++) {
                    run('LCPFlow.solveContacts', solveContacts, subOffset, this.contactsCapacity);
                    run('LCPFlow.applyDelta', applyDelta, subOffset, bodyCount);
                }
                run('LCPFlow.warmStore', warmStore, subOffset, this.contactsCapacity);
            }
            // Correção posicional por corpo a partir dos contatos do último substep.
            frame.clear(this.bodyCorrection);
            if (totalCol > 0)
                run('LCPFlow.accumulate', accumulate, stepOffset, this.contactsCapacity);
            // Commit 1× por passo: pos += vel·stepDt + correção posicional.
            run('LCPFlow.commit', commit, stepOffset, bodyCount);
        }
        // Pose de cada corpo vivo no seu Transform, na GPU (a composição da matriz vem depois, na fase transform).
        if (this.publishCount > 0)
            run('LCPFlow.publishPose', bound.compute('lcp_publish_pose'), [], this.publishCount);
    }

    /** Os pipelines das molas e das juntas seguem os pools delas: preparados quando existem, soltos quando somem. */
    private prepareLinks(ctx: Ctx): void {
        const springs = ctx.bound.slots.springs !== undefined;
        const joints = ctx.bound.slots.joints !== undefined;
        if (springs !== this.springsPrepared) {
            this.springsPrepared = springs;
            if (springs) ctx.prepare(SPRINGS);
            else ctx.release(SPRINGS.id);
        }
        if (joints !== this.jointsPrepared) {
            this.jointsPrepared = joints;
            if (joints) ctx.prepare(JOINTS);
            else ctx.release(JOINTS.id);
        }
    }

    /** Libera os kernels da grade hash (os buffers são do `LCPWork` e saem da cena com ele). */
    override dispose(): void {
        this.stopListening();
        this.index.destroy();
        this.sweep.destroy();
        this.tree.destroy();
    }

    /**
     * A cena de colisão mudou (a revisão dela, ou um mapa de donos realocado): as contagens e a forma da fase larga
     * entram nos parâmetros, e o mapa de donos de cada narrowphase (um por pipeline) é religado.
     */
    private syncColliders(ctx: Ctx): void {
        const bound = ctx.bound.slots.collision;
        const scene = bound.resource as CollisionScene;
        if (scene.revision !== this.seenCollision) {
            this.seenCollision = scene.revision;
            this.paramsDirty = true;
        }
        const sources: Sources = new Map();
        for (const shape of SHAPE_POOLS) {
            const owners = bound.bufferOf(`owners:${shape.poolKey}`);
            if (
                owners === undefined
                || owners.subkind === 'staging'
                || this.boundOwners.get(shape.poolKey) === owners
            )
                continue;
            this.boundOwners.set(shape.poolKey, owners);
            sources.set({ pipeline: shape.pipeline, resource: R.bodyOwners }, owners);
        }
        if (sources.size > 0) ctx.bind(sources);
    }

    /**
     * Pool de corpos ou de collider recriado: contatos refeitos do zero no próximo `framePrepare` (os atuais seguem
     * ligados até lá); mapas de dono e pools da narrowphase religados.
     */
    private onPoolReallocated(event: FlowEvent, ctx: Ctx): void {
        if (event.type !== 'poolReallocated') return;
        if (
            event.poolKey === this.bodiesPoolKey
            || SHAPE_POOLS.some((s) => s.poolKey === event.poolKey)
        ) {
            this.contactsStale = true;
        }
        this.syncColliders(ctx);
    }

    private contactSources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [R.contacts, this.contacts],
            [R.contactsRead, this.contacts],
            [R.bVec, this.bVec],
            [R.bVecRead, this.bVec],
            [R.warmTable, this.warm],
        ]);
    }

    private bodySources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [R.bodyCorrection, this.bodyCorrection],
            [R.bodyDelta, this.bodyDelta],
            [R.bodySplitCount, this.bodySplit],
            [R.bodySplit, this.bodySplit],
        ]);
    }

    /** Lista compactada de contatos, bias e tabela de warm start para a capacidade; devolve se recriou. */
    /**
     * Lista compactada de contatos, bias e tabela de warm start para a capacidade (a C2 realoca, nos dois sentidos);
     * devolve se os buffers mudaram. Contatos obsoletos (pool realocado): a tabela de warm start é zerada no próximo
     * quadro gravado.
     */
    private ensureContacts(bodyCount: number, totalCol: number): boolean {
        const capacity = this.contactCapacity(bodyCount, totalCol);
        if (this.contactsStale) {
            this.contactsStale = false;
            this.clearWarm = true;
        }
        if (this.contactsCapacity === capacity) return false;
        this.contactsCapacity = capacity;
        let warmCapacity = 1;
        while (warmCapacity < capacity * 2) warmCapacity *= 2;
        this.warmCapacity = warmCapacity;
        this.lcpWork.work.refresh();
        return true;
    }

    /** Buffers por corpo, crescendo em potências de 2 (a C2 realoca); devolve se mudaram. */
    private ensureBodyBuffers(bodyCount: number): boolean {
        if (this.bodyCapacity > 0 && this.bodyCapacity >= bodyCount) return false;
        let capacity = Math.max(16, this.bodyCapacity);
        while (capacity < bodyCount) capacity *= 2;
        this.bodyCapacity = capacity;
        this.lcpWork.work.refresh();
        return true;
    }

    /**
     * Antes da gravação, por quadro: os passos a gravar e a lista de poses a publicar. O resto — as contagens, as
     * capacidades e os parâmetros — só quando um evento marca, ou com outra contagem de corpos, outro passo ou outro
     * teto de passos do relógio.
     */
    private prepareFrame(ctx: Ctx): void {
        const bound = ctx.bound;
        const time = bound.slots.time.resource as Time;
        const bodyCount = bound.slots.bodies.count;
        this.steps = time.steps;
        if (
            bodyCount !== this.seenBodies
            || time.stepDt !== this.seenStepDt
            || time.stepLimit !== this.seenSteps
        )
            this.paramsDirty = true;
        this.writeFrameParams(ctx);
        this.publishCount = 0;
        if (time.steps === 0 || bodyCount === 0) return;
        this.preparePublish(bound);
    }

    /**
     * Quando um evento marca: contagens dos pools, parâmetros de narrowphase, capacidades (contatos, warm start, buffers
     * por corpo — recriados e religados aqui), as regiões de `RBSimParams` de todos os passos que um quadro pode ter (o
     * teto de passos do relógio) e a broadphase. O carimbo de cada substep e o tempo dos campos saem do relógio da cena
     * nos kernels (`rb_clock.wgsl`); cada região leva só o passo e a posição dela dentro do passo.
     */
    private writeFrameParams(ctx: Ctx): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const bound = ctx.bound;
        const time = bound.slots.time.resource as Time;
        const bodyCount = bound.slots.bodies.count;
        const steps = time.stepLimit;
        this.seenBodies = bodyCount;
        this.seenStepDt = time.stepDt;
        this.seenSteps = steps;
        if (bodyCount === 0) {
            this.work = {
                bodyCount,
                totalCol: 0,
                poolCounts: new Map(),
                boxCount: 0,
                sphereCount: 0,
                shapes: 0,
            };
            return;
        }
        // Contagens por pool; offsets cumulativos dos pools na linha de contatos do corpo.
        const poolCounts = new Map<string, number>();
        let totalCol = 0;
        const bases = new Map<string, number>();
        for (const shape of SHAPE_POOLS) {
            const count = (ctx.bound.slots.collision.resource as CollisionScene).count(
                shape.poolKey,
            );
            poolCounts.set(shape.poolKey, count);
            bases.set(shape.poolKey, totalCol);
            totalCol += count;
        }
        for (const shape of SHAPE_POOLS) {
            const count = poolCounts.get(shape.poolKey) ?? 0;
            if (count === 0) continue;
            this.resources.writeNow(
                this.lcpWork.work,
                npParamsId(shape.poolKey),
                NarrowphaseParamsSchema.pack({
                    pool_count: count,
                    pool_base: bases.get(shape.poolKey) ?? 0,
                    total_col_count: totalCol,
                }),
            );
        }
        // Regiões: por passo, uma para predict/commit (dt do passo) e uma por substep.
        const perStep = this.substeps + 1;
        const regions = steps * perStep;
        if (this.params.reserve(regions)) ctx.bind(new Map([[R.params, this.params.source()]]));
        // Buffers antes dos parâmetros: a capacidade da lista e da tabela entram em cada região.
        if (this.ensureContacts(bodyCount, totalCol)) ctx.bind(this.contactSources());
        if (this.ensureBodyBuffers(bodyCount)) ctx.bind(this.bodySources());
        const stepDt = time.stepDt;
        const accel = (
            bound.slots.gravity?.resource as GravityField | undefined
        )?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        for (let step = 0; step < steps; step++) {
            const base = step * perStep;
            this.writeParams(base, bodyCount, totalCol, stepDt, stepDt, accel, step, 0);
            for (let k = 0; k < this.substeps; k++)
                this.writeParams(
                    base + 1 + k,
                    bodyCount,
                    totalCol,
                    stepDt / this.substeps,
                    stepDt,
                    accel,
                    step,
                    k + 1,
                );
        }
        this.params.flush(regions);
        this.prepareBroadphase(ctx, bodyCount, steps);
        this.work = {
            bodyCount,
            totalCol,
            poolCounts,
            boxCount: poolCounts.get('BoxCollider') ?? 0,
            sphereCount: poolCounts.get('SphereCollider') ?? 0,
            shapes: (ctx.bound.slots.collision.resource as CollisionScene).indexLayout.shapes,
        };
    }

    /**
     * A fase larga do quadro: a montagem do índice das formas preparada para a cena de colisão corrente (até `steps`
     * montagens por quadro), as listas de pares pela capacidade e os parâmetros dos pares — recriados e religados aqui.
     */
    private prepareBroadphase(ctx: Ctx, bodyCount: number, steps: number): void {
        const collision = ctx.bound.slots.collision;
        const scene = collision.resource as CollisionScene;
        const target = collision.bufferOf('index') as StorageBufferSpec | undefined;
        const structure = scene.pairStructure;
        if (
            target !== undefined
            && (target !== this.indexTarget
                || scene.revision !== this.indexRevision
                || steps !== this.indexSteps
                || structure !== this.structure)
        ) {
            this.indexTarget = target;
            this.indexRevision = scene.revision;
            this.indexSteps = steps;
            // A grade só é montada aqui se os pares saem dela.
            const regrid = this.index.prepare(
                scene.indexLayout,
                target,
                steps,
                structure === 'grid',
            );
            this.indexParams = [this.index.offset()];
            if (this.index.gridded && (regrid || !this.packPrepared)) {
                ctx.bind(this.index.gridSources());
                if (!this.packPrepared) ctx.prepare(COLLISION_INDEX_PACK);
                this.packPrepared = true;
            }
        }
        if (this.ensurePairs(bodyCount)) ctx.bind(this.broadphaseSources());
        // A estrutura dos pares que a cena de colisão escolheu: as peças dela preparadas quando entra em vigor.
        this.structure = structure;
        if (this.structure === 'sweep') {
            if (this.sweep.prepare(scene.indexLayout.shapes, steps) || !this.sweepPrepared)
                ctx.bind(this.sweep.sources());
            if (!this.sweepPrepared) {
                ctx.prepare(COLLISION_SWEEP_KEYS);
                ctx.prepare(COLLISION_PAIRS_SWEEP);
                this.sweepPrepared = true;
            }
        }
        if (this.structure === 'tree') {
            if (this.tree.prepare(scene.indexLayout.shapes, steps) || !this.treePrepared)
                ctx.bind(this.tree.sources());
            if (!this.treePrepared) {
                ctx.prepare(COLLISION_TREE_BOXES);
                ctx.prepare(COLLISION_PAIRS_TREE);
                this.treePrepared = true;
            }
        }
        const values = {
            pair_capacity: this.pairCapacity,
            substeps: this.substeps,
            margin_scale: BROADPHASE_MARGIN_SCALE,
            skin: BROADPHASE_SKIN,
            axis: scene.sweepAxis,
        };
        const key = JSON.stringify(values);
        if (key === this.writtenBroadphase) return;
        this.resources.writeNow(
            this.lcpWork.work,
            'lcp_pair_params',
            CollisionPairParamsSchema.pack(values),
        );
        this.writtenBroadphase = key;
    }

    /** Listas de pares por forma (`bodyCount × maxPairsPerBody`); devolve se recriou. */
    private ensurePairs(bodyCount: number): boolean {
        const capacity = Math.max(64, bodyCount * this.maxPairsPerBody);
        if (this.pairCapacity > 0 && this.pairCapacity >= capacity) return false;
        let c = Math.max(64, this.pairCapacity);
        while (c < capacity) c *= 2;
        this.pairCapacity = c;
        this.lcpWork.work.refresh();
        return true;
    }

    private broadphaseSources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [P.boxPairs, this.boxPairs],
            [P.spherePairs, this.spherePairs],
            [{ pipeline: 'lcp_narrowphase_box', resource: R.pairs }, this.boxPairs],
            [{ pipeline: 'lcp_narrowphase_sphere', resource: R.pairs }, this.spherePairs],
        ]);
    }

    /** Início e tamanho da lista de poses (o grupo único do slot `poses`), escritos quando mudam. */
    private preparePublish(bound: BoundFlow<LCPSlots>): void {
        const list = bound.slots.poses.groups[0];
        this.publishCount = list?.count ?? 0;
        if (list === undefined) return;
        if (list.first === this.publishedFirst && list.count === this.publishedCount) return;
        this.resources.writeNow(
            this.lcpWork.work,
            'lcp_publish_params',
            PosePublishParamsSchema.pack({ first: list.first, count: list.count }),
        );
        this.publishedFirst = list.first;
        this.publishedCount = list.count;
    }

    /**
     * Preenche a região `region` de `RBSimParams`: `gravity.w` = dt da iteração (passo inteiro em predict/commit,
     * `stepDt / substeps` nos substeps), `dt_frame` = `stepDt`, as capacidades, o passo e a posição dentro dele.
     */
    private writeParams(
        region: number,
        bodyCount: number,
        totalCol: number,
        iterationDt: number,
        stepDt: number,
        accel: readonly number[],
        step: number,
        substep: number,
    ): void {
        this.params.write(region, {
            gravity: [accel[0] ?? 0, accel[1] ?? -9.81, accel[2] ?? 0, iterationDt],
            body_count: bodyCount,
            collider_count: totalCol,
            max_contacts: this.contactsCapacity,
            solve_iters: this.solveIters,
            dt_frame: stepDt,
            restitution: 0.2,
            penetration_slop: 0.005,
            linear_damping: 0.1,
            angular_damping: 0.1,
            substep,
            predictive_threshold: 0.02,
            restitution_threshold: 0.5,
            sleep_lin_threshold: 0.05,
            warm_capacity: this.warmCapacity,
            baumgarte_beta: 0.2,
            warm_start_factor: 1.0,
            step,
            substeps: this.substeps,
            field_density: 0,
        });
    }

    private pairOverflowWarned = false;

    /** Avisa (uma vez) quando a broadphase encontrou mais pares candidatos que a capacidade das listas. */
    protected reportPairOverflow(overflow: number): void {
        if (overflow === 0 || this.pairOverflowWarned) return;
        this.pairOverflowWarned = true;
        console.warn(
            `[LCPFlow] ${overflow} pares candidatos acima da capacidade (${this.pairCapacity} por forma) foram `
                + 'ignorados — aumente LCPFlowOptions.maxPairsPerBody.',
        );
    }

    /** Avisa (uma vez) quando a narrowphase encontrou mais contatos que a capacidade da lista compactada. */
    protected reportContactOverflow(count: number, overflow: number): void {
        if (overflow === 0 || this.overflowWarned) return;
        this.overflowWarned = true;
        console.warn(
            `[LCPFlow] ${overflow} contatos acima da capacidade (${this.contactsCapacity}; ${count} encontrados no `
                + 'último substep) foram ignorados — aumente LCPFlowOptions.maxContactsPerBody.',
        );
    }
}

/** Id do descritor dos parâmetros de narrowphase da forma no trabalho. */
function npParamsId(poolKey: string): string {
    return `lcp_np_params_${poolKey}`;
}
