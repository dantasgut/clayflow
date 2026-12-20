import { KinematicTargetSchema } from '../bodies/KinematicControl';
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
import { BODY_SLEEP_SPEED } from '../sleep/shaders';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowEvent, FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type BodiesSlot,
    type EntitiesSlot,
    type PoolSlot,
    type PoolsSlot,
    type ChannelSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import { Time } from '../../../scene/time/Time';
import type { World } from '../../../scene/world/World';
import { AtomicAllocCounterSchema, wordBuffer } from '../../gpu/compute/schemas';
import {
    COLLISION_CLASSES,
    CollisionPairArgsSchema,
    CollisionPairCountsSchema,
    CollisionPairParamsSchema,
    CollisionPairSchema,
} from '../schemas/broadphase';
import { Transform } from '../../scene/Transform';
import { RigidBody } from '../bodies/RigidBody';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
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
import { CollisionContactSchema, type CollisionPairStructure } from '../collision/schemas';
import { PlaneCollider } from '../colliders/PlaneCollider';
import {
    COLLISION_NARROW_GJK,
    COLLISION_NARROW_PLANE,
    COLLISION_NARROW_POINT,
    COLLISION_NARROW_SAT,
    COLLISION_NARROW_MESH_MESH,
    COLLISION_NARROW_MESH_PLANE,
    COLLISION_NARROW_SDF,
    COLLISION_NARROW_SEGMENT,
    COLLISION_PAIRS_ARGS,
    COLLISION_PAIRS_GRID,
    COLLISION_PAIRS_MARGIN,
    collisionPairResources as P,
} from '../shaders/collision';
import { GravityField } from '../forcefields/GravityField';
import { RBSimParamsSchema } from '../schemas/simParams';
import {
    RB_COLORS,
    RBBodyDeltaSchema,
    RBContactSchema,
    RBWarmEntrySchema,
} from '../schemas/simState';
import {
    lcpResources as R,
    rbBuildLcp,
    rbContactEdges,
    rbIsland,
    rbLcpCommit,
    rbPredict,
    rbJointPairs,
    rbIslandJoints,
    rbIslandSprings,
    rbJointEdges,
    rbJoints,
    rbPublishPose,
    rbSolveLcp,
    rbSprings,
    rbToi,
    rbToiSurface,
} from '../shaders/lcp';
import { JointConstraint } from '../constraints/JointConstraint';
import { SpringConstraint } from '../constraints/SpringConstraint';
import { PosePublishParamsSchema, RigidPoseInstanceSchema, rigidPoseRecord } from '../schemas/pose';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { GraphColorRounds } from '../../gpu/compute/GraphColorer';
import { graphColorRoundsResources as G } from '../../gpu/compute/shaders';

/** Contatos por par no máximo: o conjunto reduzido da fase estreita. */
const RB_MAX_CONTACTS_PER_PAIR = 4;
/** Contatos por corpo na capacidade padrão da lista compactada (research R19). */
const DEFAULT_MAX_CONTACTS_PER_BODY = 32;
/** Pares candidatos por corpo e por forma na capacidade padrão da broadphase (spec 007). */
const DEFAULT_MAX_PAIRS_PER_BODY = 64;
/** Fator da margem preditiva da broadphase (1: a velocidade é a do próprio substep). */
const BROADPHASE_MARGIN_SCALE = 1;
/** Folga absoluta da broadphase (m), contra arredondamento na fronteira do par. */
const BROADPHASE_SKIN = 1e-3;
/**
 * O teto da velocidade com que o contato desfaz a penetração (m/s): acima dele a sobreposição se desfaz em mais de um
 * substep (formas muito sobrepostas se afastam, não são lançadas).
 */
const CONTACT_PUSH_LIMIT = 3;
/**
 * A mola que desfaz a penetração (a restrição mole, spec 046, R10): a frequência (Hz; o solver a limita a um quarto da
 * taxa dos subpassos) e a razão de amortecimento.
 */
const CONTACT_HERTZ = 120;
/** A penetração que o contato tolera sem empurrar (m). */
const CONTACT_SLOP = 0;
/** Regiões de parâmetros de um subpasso: a dele e uma por cor do solve. */
const SUBSTEP_REGIONS = 1 + RB_COLORS;
/**
 * Rodadas da coloração dos pares por passo (spec 046, R11): cada rodada dá cor a no máximo um par por corpo; o que
 * sobra vai para a cor de sobra.
 */
const COLOR_ROUNDS = 16;
/** Rodadas do rótulo das ilhas por passo (spec 046, R12): cada uma liga os pares e encurta as cadeias à metade. */
const ISLAND_ROUNDS = 12;
const CONTACT_DAMPING = 10;
/** Passos de física entre duas leituras do contador de excedente de contatos (diagnóstico, sem bloquear). */
const OVERFLOW_CHECK_FRAMES = 60;
/**
 * Quadros entre duas hierarquias novas da árvore das formas (spec 046, R4): entre elas só as caixas são reajustadas, a
 * cada passo. É a espera do estágio (uma só): a amostragem do excedente acontece a cada `OVERFLOW_CHECK_FRAMES /
 * TREE_REBUILD_FRAMES` esperas.
 */
const TREE_REBUILD_FRAMES = 10;

/**
 * A fase estreita por classe de par (spec 046, R6): o programa de cada classe, disparado pela lista dela (a entrada da
 * classe nos argumentos do despacho indireto), na ordem das classes.
 */
const NARROW_CLASSES = (
    [
        [COLLISION_NARROW_POINT, 'point'],
        [COLLISION_NARROW_SEGMENT, 'segment'],
        [COLLISION_NARROW_SAT, 'polyhedra'],
        [COLLISION_NARROW_GJK, 'convex'],
    ] as const
).map(([pipeline, args]) => ({
    id: pipeline.id,
    pipeline,
    label: `LCPFlow.narrow.${args}`,
    offset: CollisionPairArgsSchema.offsetOf(args),
}));

/**
 * O tempo de impacto do corpo rápido (spec 046, R9): o avanço conservador por classe de par (despacho indireto pela
 * lista da classe), contra os planos e contra as superfícies.
 */
const TOI_CLASSES = (['point', 'segment', 'polyhedra', 'convex'] as const).map((args) => ({
    pipeline: {
        id: `lcp_toi_${args}`,
        role: 'compute',
        shader: rbToi,
        entryPoints: [`rb_toi_${args}_main`],
    } satisfies PipelineDescriptor,
    offset: CollisionPairArgsSchema.offsetOf(args),
}));
const TOI_PLANE: PipelineDescriptor = {
    id: 'lcp_toi_plane',
    role: 'compute',
    shader: rbToi,
    entryPoints: ['rb_toi_plane_main'],
};
const TOI_SURFACE: PipelineDescriptor = {
    id: 'lcp_toi_surface',
    role: 'compute',
    shader: rbToiSurface,
    entryPoints: ['rb_toi_surface_main'],
};

/** Fontes de ligação do Flow: por recurso (todos os pipelines) ou por recurso num pipeline. */
type Sources = Map<BindingKey, BindingSource>;

/** Opções do `LCPFlow`. */
export interface LCPFlowOptions {
    /** Substeps de detecção + solve por passo de física (padrão 4). O passo vem do `Time` da cena. */
    readonly substeps?: number;
    /** Iterações do solve dos contatos por substep (pela ordem das cores), com a correção de penetração (padrão 1). */
    readonly solveIters?: number;
    /** Iterações de relaxamento por substep (sem a correção de penetração, depois de a posição andar; padrão 1). */
    readonly relaxIters?: number;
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
     * O pool `Transform`, escrito pela pose dos corpos (a posse acima): vem depois do grafo de geometria, que escreve nele
     * a intenção das instâncias das peças (spec 049) — e do colisor de malha de um grafo, que o grafo alimenta.
     */
    readonly transforms: PoolSlot<false>;
    /**
     * O espaço de trabalho do solver (spec 039): parâmetros, contatos, warm start, buffers por corpo, broadphase e grade
     * hash.
     */
    readonly work: WorkSlot<LCPWork>;
    /**
     * A tabela de partida a quente (spec 046, R13; constituição VII): série do canal temporal no trabalho, de duas
     * fatias — a atual, gravada no fim de cada passo, e a do quadro anterior, lida no primeiro passo do quadro.
     */
    readonly warm: ChannelSlot<false>;
}

/** O descritor da série da tabela de partida a quente no trabalho. */
const WARM_SERIES = 'lcp_warm';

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
        transforms: slot.pool(Transform.schema.name, { access: 'write', after: ['GraphFlow'] }),
        work: slot.work(() => work),
        warm: slot.channel(LCPWork.schema, WARM_SERIES, {
            select: (r) => r === work,
            access: 'write',
        }),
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
    entryPoints: ['rb_joints_color_main'],
};
const JOINTS_SPARE: PipelineDescriptor = {
    id: 'lcp_joints_spare',
    role: 'compute',
    shader: rbJoints,
    entryPoints: ['rb_joints_spare_main'],
};
/** As arestas das juntas para a coloração (spec 046, R11) e a ligação das juntas e das molas nas ilhas (R12). */
const JOINT_EDGES: PipelineDescriptor = {
    id: 'lcp_joint_edges',
    role: 'compute',
    shader: rbJointEdges,
    entryPoints: ['rb_joint_edges_main'],
};
const JOINT_EDGE_COUNT: PipelineDescriptor = {
    id: 'lcp_joint_edge_count',
    role: 'compute',
    shader: rbJointEdges,
    entryPoints: ['rb_joint_edge_count_main'],
};
/** Os pipelines que leem o resultado da coloração das juntas (ligado a eles; o dos pares é o do resto do Flow). */
const JOINT_READERS = [JOINTS.id, JOINTS_SPARE.id] as const;
const ISLAND_JOINTS: PipelineDescriptor = {
    id: 'lcp_island_joints',
    role: 'compute',
    shader: rbIslandJoints,
    entryPoints: ['rb_island_joints_main'],
};
const ISLAND_SPRINGS: PipelineDescriptor = {
    id: 'lcp_island_springs',
    role: 'compute',
    shader: rbIslandSprings,
    entryPoints: ['rb_island_springs_main'],
};
/** Passadas das juntas por substep (Gauss-Seidel cor a cor). */
const JOINT_ITERATIONS = 8;

/** Os pares de corpos ligados por junta (spec 046, R6): a tabela dos pares que não colidem, refeita por quadro. */
const JOINT_PAIRS: PipelineDescriptor = {
    id: 'lcp_joint_pairs',
    role: 'compute',
    shader: rbJointPairs,
    entryPoints: ['rb_joint_pairs_main'],
};
/** Entradas da tabela dos pares que não colidem por junta (a sondagem fica curta) e o mínimo dela. */
const EXEMPT_ENTRIES_PER_JOINT = 4;
const EXEMPT_ENTRIES_MIN = 16;

/** Contagens do quadro decididas em `framePrepare`. */
interface FrameWork {
    readonly bodyCount: number;
    /** As formas da cena (0: nenhum contato a procurar). */
    readonly totalCol: number;
    /** Os planos e as superfícies da cena: testados contra toda forma (sem par). */
    readonly planes: number;
    readonly surfaces: number;
    /** Formas de caixa finita: as que formam pares. */
    readonly finite: number;
    /** Formas do índice (todas: os planos e as superfícies também têm linha na tabela). */
    readonly shapes: number;
    /** As invocações das fases estreitas contra as superfícies: forma × superfície, superfície × plano e os pares de
     * superfícies (o corpo de malha, spec 046 T076). */
    readonly surfacePairs: number;
    readonly meshPlanes: number;
    readonly meshPairs: number;
}

/**
 * O estado do estágio: simulando (`running`) ou à espera da leitura de volta do contador de excedente (`reading`).
 * Muda só pela tabela de transições (`timerElapsed`, `readDelivered`).
 */
type LcpState = 'running' | 'reading';

/**
 * LCPFlow — o solver de corpos rígidos. O quadro executa `time.steps` passos de `time.stepDt`; cada passo procura os
 * contatos uma vez e os resolve em `substeps` subpassos, cada trecho com a sua região de parâmetros (`PerStepUniforms`,
 * offset dinâmico). Etapas de um passo:
 *
 *   1. a pose do começo do passo; a tabela de formas e os pares candidatos (a fase larga, spec 046)
 *   2. a fase estreita    — um programa por classe de par de formas, mais o plano e a superfície (spec 046, R6):
 *                           o registro de contato, só geometria, em blocos por par
 *   3. a ordem por cores  — os pares coloridos na GPU (dois pares da mesma cor nunca tocam o mesmo corpo) e a lista
 *                           deles por cor (`rb_color.wgsl`, R11)
 *   4. `rb_build_lcp`     — a linha do solve de cada contato: os pontos presos aos corpos, as massas efetivas, o atrito
 *                           do par no centro do contato e a partida a quente do passo anterior
 *   5. a cada subpasso    — a velocidade (gravidade, campos, amortecimento), as molas e as juntas, a partida a quente,
 *                           os contatos cor a cor com a correção de penetração mole (R10), a posição, e os contatos de
 *                           novo sem a correção (o relaxamento)
 *   6. ao fim             — a restituição, a gravação da partida a quente, as ilhas (o sono da ilha inteira, R12) e o
 *                           fechamento (`rb_lcp_commit`)
 *
 * Modelo de slots: o pool de corpos, o `Time`, o `GravityField` (opcional), os pools de collider e a cena de colisão
 * (`CollisionScene`, spec 046: o índice das formas, que o solver grava a cada passo). O espaço de trabalho — os
 * parâmetros por região, a lista de contatos e as linhas do solve, a tabela de partida a quente, os buffers por corpo
 * (as somas do solve, as marcas de cor, as ilhas), as listas de pares por classe e por cor — é do Resource de trabalho
 * (`LCPWork`, spec 039): redimensionado e religado em transições (`framePrepare`, pools realocados, colliders), nunca
 * no `dispatch`.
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
    /** Os materiais mecânicos (C22): a edição de um chega aos corpos rígidos feitos dele. */
    override readonly listens = [MechanicalMaterial.schema];

    private readonly core: EngineCore;
    private readonly resources: ResourceDirectory;
    private readonly lcpWork: WorkContext;
    private readonly world: World;
    private readonly bodiesPoolKey: string;
    /** A revisão da cena de colisão já vista. */
    private seenCollision = -1;
    private readonly substeps: number;
    private readonly solveIters: number;
    private readonly relaxIters: number;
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
    /**
     * A ordem por cores (spec 046, R11) pela coloração do motor: a dos pares em contato, a cada passo, e a das juntas,
     * quando o pool delas muda. O resultado da dos pares liga a todo o Flow; o das juntas, aos programas delas.
     */
    private readonly pairColors: GraphColorRounds;
    private readonly jointColors: GraphColorRounds;
    private pairColorsBound = false;
    private jointColorsBound = false;
    /** Quadros de espera desde a última amostragem do excedente. */
    private waits = 0;
    /** A estrutura de que os pares saem neste quadro (a da cena de colisão). */
    private structure: CollisionPairStructure = 'grid';
    /** A estrutura gravada por último (a escolhida só vale com os programas dela prontos; antes, o índice). */
    private recorded: CollisionPairStructure = 'grid';
    /** O offset dinâmico dos parâmetros da montagem (uma região). */
    private indexParams: number[] = [0];
    private pairCapacity = 0;
    /** O quanto a gravidade aproxima duas formas num passo (|g| · dt²), somado à folga da margem dos pares. */
    private gravityReach = 0;
    /** Entradas da tabela dos pares que não colidem (potência de 2) e se ela tem pares gravados. */
    private exemptEntries = EXEMPT_ENTRIES_MIN;
    private exemptFilled = false;
    /** A capacidade das juntas pode ter mudado (um evento marcou): a tabela é conferida no próximo quadro. */
    private exemptDirty = true;
    /** As listas das cores das juntas (pela capacidade do pool delas) e se a coloração espera ser refeita. */
    private jointCapacity = 1;
    private jointColorsDirty = true;
    /** Os pools das molas e das juntas podem ter entrado ou saído (um evento de slot): os pipelines são conferidos. */
    private linksDirty = true;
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
        this.substeps = Math.max(1, options.substeps ?? 8);
        this.solveIters = Math.max(1, options.solveIters ?? 1);
        this.relaxIters = Math.max(0, options.relaxIters ?? 1);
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
        this.pairColors = new GraphColorRounds(this.lcpWork, {
            discriminator: 'lcp_pair_colors',
            maxColors: RB_COLORS,
            label: 'LCPFlow.pairColors',
        });
        this.jointColors = new GraphColorRounds(this.lcpWork, {
            discriminator: 'lcp_joint_colors',
            maxColors: RB_COLORS,
            label: 'LCPFlow.jointColors',
        });
        this.params = new PerStepUniforms(this.lcpWork, {
            id: 'lcp_sim_params',
            schema: RBSimParamsSchema,
        });
        this.params.reserve(1 + this.substeps * SUBSTEP_REGIONS);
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
            compute('lcp_build', rbBuildLcp, 'rb_build_lcp'),
            compute('lcp_warm_apply', rbSolveLcp, 'rb_warm_apply_main'),
            compute('lcp_solve_contacts', rbSolveLcp, 'rb_solve_contacts_main'),
            compute('lcp_apply_delta', rbSolveLcp, 'rb_apply_body_delta_main'),
            compute('lcp_warm_store', rbSolveLcp, 'rb_warm_store_main'),
            compute('lcp_relax_contacts', rbSolveLcp, 'rb_relax_contacts_main'),
            compute('lcp_solve_color', rbSolveLcp, 'rb_solve_color_main'),
            compute('lcp_relax_color', rbSolveLcp, 'rb_relax_color_main'),
            // A ordem por cores (spec 046, R11): a coloração dos pares e a lista deles por cor, a cada passo.
            // As ilhas (spec 046, R12): o rótulo dos corpos ligados por contato e o sono da ilha inteira.
            compute('lcp_island_begin', rbIsland, 'rb_island_begin_main'),
            compute('lcp_island_link', rbIsland, 'rb_island_link_main'),
            compute('lcp_island_jump', rbIsland, 'rb_island_jump_main'),
            compute('lcp_island_copy', rbIsland, 'rb_island_copy_main'),
            compute('lcp_island_mark', rbIsland, 'rb_island_mark_main'),
            compute('lcp_contact_args', rbContactEdges, 'rb_contact_args_main'),
            compute('lcp_contact_edges', rbContactEdges, 'rb_contact_edges_main'),
            compute('lcp_spare_split', rbContactEdges, 'rb_spare_split_main'),
            compute('lcp_restitution', rbSolveLcp, 'rb_restitution_main'),
            compute('lcp_position', rbPredict, 'rb_integrate_position_main'),
            compute('lcp_commit', rbLcpCommit, 'rb_lcp_commit_main'),
            // A fase larga das formas (spec 046): a tabela a cada passo e os pares a cada substep.
            COLLISION_INDEX_BEGIN,
            COLLISION_TABLE,
            COLLISION_PAIRS_MARGIN,
            COLLISION_PAIRS_GRID,
            COLLISION_PAIRS_ARGS,
            // A fase estreita (spec 046, R6): por classe de par, o plano e a superfície.
            ...NARROW_CLASSES.map((c) => c.pipeline),
            COLLISION_NARROW_PLANE,
            COLLISION_NARROW_SDF,
            COLLISION_NARROW_MESH_PLANE,
            COLLISION_NARROW_MESH_MESH,
            ...TOI_CLASSES.map((c) => c.pipeline),
            TOI_PLANE,
            TOI_SURFACE,
            {
                id: 'lcp_publish_pose',
                role: 'compute',
                shader: rbPublishPose,
                entryPoints: ['rb_publish_pose_main'],
            },
        ];
        const colliders = {
            run: (_e: unknown, c: Ctx) => {
                this.linksDirty = true;
                this.syncColliders(c);
                this.paramsDirty = true;
                this.exemptDirty = true;
            },
        };
        this.transitions = {
            '*': {
                // O trabalho já está na cena: as fontes privadas ligam ao que a C2 alocou.
                slotsResolved: {
                    to: 'running',
                    run: (_e, c) => {
                        // Os alvos dos corpos cinemáticos (spec 045, T049): o pool existe mesmo sem nenhum.
                        this.resources.ensurePool(KinematicTargetSchema);
                        // A amostragem do contador de excedente: a primeira espera.
                        c.timer(TREE_REBUILD_FRAMES);
                        c.bind(
                            new Map<BindingKey, BindingSource>([
                                ...this.privateSources(),
                                ...this.contactSources(),
                                ...this.bodySources(),
                                ...this.broadphaseSources(),
                                ...this.exemptSources(),
                                ...this.jointSources(),
                            ]),
                        );
                        this.pairColorsBound = false;
                        this.jointColorsBound = false;
                        this.prepareColors(c);
                        this.syncColliders(c);
                        this.paramsDirty = true;
                    },
                },
                slotChanged: colliders,
                // Entidades com collider entram/saem em massa: só marca; a reconstrução é uma por quadro (framePrepare).
                entitiesChanged: {
                    run: () => {
                        this.paramsDirty = true;
                        this.jointColorsDirty = true;
                    },
                },
                poolReallocated: {
                    run: (e, c) => {
                        this.onPoolReallocated(e, c);
                        this.paramsDirty = true;
                        this.exemptDirty = true;
                        this.jointColorsDirty = true;
                    },
                },
                slotLost: 'ignore',
                // O material chega como pool (`poolWritten`); a entrada dele na cena não muda nada aqui.
                resourceReady: 'ignore',
                // Um material mudou (C22): o que ele dá aos corpos rígidos é regravado no registro deles.
                poolWritten: {
                    run: (e, c) => {
                        if (e.type === 'poolWritten' && e.schema === MechanicalMaterial.schema)
                            this.refreshMaterials(c);
                    },
                },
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
            {
                id: 'lcp_pair_counts',
                role: 'storage-rw',
                schema: CollisionPairCountsSchema,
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
                schema: CollisionPairArgsSchema,
                upload: 'never',
            },
            // As arestas das juntas para a coloração e a contagem delas; os argumentos dos contatos do passo.
            wordBuffer('lcp_joint_edges', this.jointCapacity * 16),
            wordBuffer('lcp_joint_edge_count', 4),
            wordBuffer('lcp_contact_args', 16, 'indirect'),
        ];
        if (this.contactsCapacity > 0)
            out.push(
                typed('lcp_contacts', CollisionContactSchema, this.contactsCapacity),
                typed('lcp_rows', RBContactSchema, this.contactsCapacity),
                wordBuffer('lcp_contact_edges', this.contactsCapacity * 16),
                {
                    ...typed(WARM_SERIES, RBWarmEntrySchema, this.warmCapacity),
                    history: { depth: 2 },
                },
            );
        // A tabela dos pares de corpos que não colidem: duas palavras por entrada.
        out.push(wordBuffer('lcp_exempt', this.exemptEntries * 8));
        if (this.bodyCapacity > 0)
            out.push(
                typed('lcp_body_delta', RBBodyDeltaSchema, this.bodyCapacity),
                wordBuffer('lcp_body_split', this.bodyCapacity * 4),
                wordBuffer('lcp_body_overflow', this.bodyCapacity * 4),
                wordBuffer('lcp_island_label', this.bodyCapacity * 4),
                wordBuffer('lcp_island_awake', this.bodyCapacity * 4),
                wordBuffer('lcp_island_before', this.bodyCapacity * 4),
                wordBuffer('lcp_toi', this.bodyCapacity * 4),
            );
        if (this.pairCapacity > 0)
            out.push(
                typed('lcp_pairs', CollisionPairSchema, COLLISION_CLASSES * this.pairCapacity),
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
    /** Contagens de pares candidatos por classe (`CollisionPairCounts`). */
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
    /** Os contatos da fase estreita (só geometria) e as linhas do solve, no mesmo índice. */
    private get contacts(): StorageBufferSpec {
        return this.own('lcp_contacts');
    }
    private get rows(): StorageBufferSpec {
        return this.own('lcp_rows');
    }
    private get bodyDelta(): StorageBufferSpec {
        return this.own('lcp_body_delta');
    }
    private get bodySplit(): StorageBufferSpec {
        return this.own('lcp_body_split');
    }
    private get bodyOverflow(): StorageBufferSpec {
        return this.own('lcp_body_overflow');
    }
    private get islandLabel(): StorageBufferSpec {
        return this.own('lcp_island_label');
    }
    private get islandAwake(): StorageBufferSpec {
        return this.own('lcp_island_awake');
    }
    /** O tempo de impacto de cada corpo rápido no passo. */
    private get toi(): StorageBufferSpec {
        return this.own('lcp_toi');
    }
    /** Os argumentos do despacho que percorre os contatos do passo. */
    private get contactArgs(): IndirectBufferSpec {
        return this.own('lcp_contact_args');
    }
    private get exempt(): StorageBufferSpec {
        return this.own('lcp_exempt');
    }
    /** Os pares candidatos: uma faixa de `pairCapacity` por classe. */
    private get pairs(): StorageBufferSpec {
        return this.own('lcp_pairs');
    }

    /** Fontes privadas fixas: parâmetros, contadores, publicação e as contagens dos pares. */
    private privateSources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [R.params, this.params.source()],
            [P.contactCounter, this.counter],
            [R.counter, this.counter],
            [R.publish, this.publishParams],
            [P.params, this.pairParams],
            [P.counts, this.pairCounts],
            [P.countsRead, this.pairCounts],
            [P.args, { kind: 'buffer', buffer: this.npArgs }],
            [R.contactArgs, { kind: 'buffer', buffer: this.contactArgs }],
        ]);
    }

    contactBuffers(): {
        /** Contatos do último substep (`CollisionContact`: só geometria), ou `null` antes da primeira alocação. */
        readonly contacts: StorageBufferSpec | null;
        /** As linhas do solve dos mesmos contatos (`RBContact`), ou `null` antes da primeira alocação. */
        readonly rows: StorageBufferSpec | null;
        /** Bytes por linha do solve. */
        readonly rowBytes: number;
        /** Contador de contatos reservados (`AtomicAllocCounter`). */
        readonly counter: StorageBufferSpec;
        /** Contatos que cabem no buffer. */
        readonly capacity: number;
        /** Bytes por contato (stride do struct `CollisionContact`). */
        readonly recordBytes: number;
        /** Contagens de pares candidatos do último substep (`CollisionPairCounts`: por classe, excedente, margem). */
        readonly pairCounts: StorageBufferSpec;
        /** Os pares candidatos do último substep (`CollisionPair`: forma A, forma B), uma faixa por classe. */
        readonly pairs: StorageBufferSpec;
        /** Pares que cabem em cada faixa. */
        readonly pairCapacity: number;
        /** A estrutura de que os pares saíram na última gravação (a escolhida, com os programas dela prontos). */
        readonly pairStructure: CollisionPairStructure;
        /**
         * O estado das cores do último passo (`GC_SLOTS` palavras por parte): os pares de cada cor em `[c]` e os da cor
         * de sobra em `[RB_COLORS]`.
         */
        readonly colorState: StorageBufferSpec;
    } {
        return {
            contacts:
                (this.resources.bufferOf(this.lcpWork.work, 'lcp_contacts') as
                    | StorageBufferSpec
                    | undefined) ?? null,
            rows:
                (this.resources.bufferOf(this.lcpWork.work, 'lcp_rows') as
                    | StorageBufferSpec
                    | undefined) ?? null,
            rowBytes: RBContactSchema.stride,
            counter: this.counter,
            capacity: this.contactsCapacity,
            recordBytes: CollisionContactSchema.stride,
            pairCounts: this.pairCounts,
            pairs: this.pairs,
            pairCapacity: this.pairCapacity,
            pairStructure: this.recorded,
            colorState: this.pairColors.resultSources().get(G.stateRead) as StorageBufferSpec,
        };
    }

    /**
     * Capacidade da lista compactada de contatos (research R19): no máximo 4 contatos por par,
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
                Math.floor(
                    maxBinding / Math.max(RBContactSchema.stride, CollisionContactSchema.stride),
                ),
            ),
        );
    }

    /**
     * Grava os passos do quadro (as contagens e as capacidades refeitas por evento; os carimbos pelo relógio da cena).
     */
    dispatch(frame: Frame, bound: BoundFlow<LCPSlots>): void {
        const work = this.work;
        if (work === null || this.steps === 0 || work.bodyCount === 0) return;
        const { bodyCount, totalCol } = work;
        const perStep = 1 + this.substeps * SUBSTEP_REGIONS;
        const predict = bound.compute('lcp_predict');
        const gravity = bound.compute('lcp_gravity');
        const build = bound.compute('lcp_build');
        const warmApply = bound.compute('lcp_warm_apply');
        const solveContacts = bound.compute('lcp_solve_contacts');
        const applyDelta = bound.compute('lcp_apply_delta');
        const warmStore = bound.compute('lcp_warm_store');
        const relaxContacts = bound.compute('lcp_relax_contacts');
        const restitution = bound.compute('lcp_restitution');
        const position = bound.compute('lcp_position');
        const solveColor = bound.compute('lcp_solve_color');
        const relaxColor = bound.compute('lcp_relax_color');
        const islandBegin = bound.compute('lcp_island_begin');
        const islandLink = bound.compute('lcp_island_link');
        const islandJump = bound.compute('lcp_island_jump');
        const islandCopy = bound.compute('lcp_island_copy');
        const islandMark = bound.compute('lcp_island_mark');
        const contactArgs = bound.compute('lcp_contact_args');
        const contactEdges = bound.compute('lcp_contact_edges');
        const spareSplit = bound.compute('lcp_spare_split');
        const pairArgsBuffer = this.pairColors.args;
        const allContacts = 0;
        const spareOffset = this.pairColors.argsOffset(RB_COLORS);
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
        // A fase estreita não lê os parâmetros do solver: os dela são os dos pares, e o subpasso vem do relógio.
        const narrow = (label: string, p: PreparedCompute, invocations: number): void => {
            frame.compute(label, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind);
                pass.dispatch.invocations(invocations, WORKGROUP_SIZE.value);
            });
        };
        const narrowPlane = bound.compute(COLLISION_NARROW_PLANE.id);
        const toiPlane = bound.compute(TOI_PLANE.id);
        const toiSurface = bound.compute(TOI_SURFACE.id);
        const narrowSdf = bound.compute(COLLISION_NARROW_SDF.id);
        const narrowMeshPlane = bound.compute(COLLISION_NARROW_MESH_PLANE.id);
        const narrowMeshMesh = bound.compute(COLLISION_NARROW_MESH_MESH.id);
        // As molas e as juntas: o pipeline de cada uma, se o pool tem alguma e o kernel está pronto.
        const linked = (id: string, count: number): PreparedCompute | undefined => {
            const p = bound.pipelines.get(id);
            return count > 0 && p?.role === 'compute' && p.ready ? p : undefined;
        };
        const jointCount = bound.slots.joints?.count ?? 0;
        const springCount = bound.slots.springs?.count ?? 0;
        const springs = linked(SPRINGS.id, springCount);
        // As juntas cor a cor só com a coloração delas pronta.
        const jointsColored = this.jointColors.ready();
        const joints = jointsColored ? linked(JOINTS.id, jointCount) : undefined;
        const jointsSpare = jointsColored ? linked(JOINTS_SPARE.id, jointCount) : undefined;
        const islandJoints = linked(ISLAND_JOINTS.id, jointCount);
        const islandSprings = linked(ISLAND_SPRINGS.id, springCount);
        const { finite, planes, surfaces, shapes, surfacePairs, meshPlanes, meshPairs } = work;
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
        // A série da partida a quente: a fatia atual (zerada e regravada a cada passo) e a anterior.
        const warm = bound.slots.warm;
        const warmCurrent = warm.buffer(0) as StorageBufferSpec;
        // Slots dos corpos mudaram (pool realocado): a partida a quente recomeça do zero — a fatia anterior não vale.
        if (this.clearWarm) {
            warm.invalidate();
            frame.clear(warm.buffer(1) as StorageBufferSpec);
            this.clearWarm = false;
        }
        // Os pares de corpos ligados por junta: a tabela refeita das juntas do quadro (e zerada quando elas somem).
        const jointPairs = linked(JOINT_PAIRS.id, bound.slots.joints?.count ?? 0);
        if (jointPairs !== undefined || this.exemptFilled) {
            frame.clear(this.exempt);
            this.exemptFilled = jointPairs !== undefined;
        }
        if (jointPairs !== undefined)
            frame.compute('LCPFlow.jointPairs', (pass) => {
                pass.bind.setPipeline(jointPairs.spec);
                jointPairs.bindTo(pass.bind);
                pass.dispatch.workgroups(1);
            });
        // A coloração das juntas: só quando o pool delas mudou (por evento).
        if (this.jointColorsDirty) {
            if (joints !== undefined) this.recordJointColors(frame, bound);
        }
        for (let step = 0; step < this.steps; step++) {
            const stepOffset = [this.params.offset(step * perStep)];
            // Predict 1× por passo: damping, giroscópico e pose predita.
            run('LCPFlow.predict', predict, stepOffset, bodyCount);
            // O tempo de impacto do passo recomeça (o fechamento o lê, com ou sem contatos).
            frame.clear(this.toi);
            // A tabela de formas (e a grade, com muitas) 1× por passo: a pose predita é a do passo inteiro; os pares, em
            // cada substep.
            if (shapes > 0) {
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
            // Os contatos do passo: a lista e os contatos por corpo recomeçam (no fluxo de comandos); os pares e a fase estreita rodam uma vez, na pose do começo.
            const contacts = totalCol > 0 && this.pairColors.ready();
            if (contacts) {
                frame.clear(this.counter);
                frame.clear(this.bodySplit);
                frame.clear(this.bodyDelta);
                if (finite > 0) {
                    frame.clear(this.pairCounts);
                    frame.compute('LCPFlow.pairs', (pass) => {
                        // A maior margem de movimento do passo, antes dos pares por qualquer estrutura.
                        pass.bind.setPipeline(pairMargin.spec);
                        pairMargin.bindTo(pass.bind);
                        pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
                        const by = treePairs ?? sweepPairs ?? pairs;
                        pass.bind.setPipeline(by.spec);
                        by.bindTo(pass.bind);
                        pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
                        pass.bind.setPipeline(pairArgs.spec);
                        pairArgs.bindTo(pass.bind);
                        pass.dispatch.workgroups(1);
                    });
                }
                // Os planos e as superfícies contra toda forma; os pares, pela lista da classe (despacho indireto).
                if (planes > 0) narrow('LCPFlow.narrow.plane', narrowPlane, shapes * planes);
                if (finite > 0)
                    frame.compute('LCPFlow.narrow', (pass) => {
                        for (const c of NARROW_CLASSES) {
                            const p = bound.compute(c.id);
                            pass.marker(c.label);
                            pass.bind.setPipeline(p.spec);
                            p.bindTo(pass.bind);
                            pass.dispatch.workgroupsIndirect(this.npArgs, c.offset);
                        }
                    });
                if (surfaces > 0) narrow('LCPFlow.narrow.surface', narrowSdf, surfacePairs);
                // O corpo de malha (spec 046, T076) contra os planos e contra as outras superfícies.
                if (meshPlanes > 0) narrow('LCPFlow.narrow.meshPlane', narrowMeshPlane, meshPlanes);
                if (surfaces > 1) narrow('LCPFlow.narrow.meshMesh', narrowMeshMesh, meshPairs);
                // A ordem por cores: as arestas dos pares (os argumentos dos contatos do passo antes) e a coloração do
                // motor sobre elas, a lista da cor de cada par.
                frame.compute('LCPFlow.contactEdges', (pass) => {
                    pass.bind.setPipeline(contactArgs.spec);
                    contactArgs.bindTo(pass.bind, { draw: stepOffset });
                    pass.dispatch.workgroups(1);
                    pass.bind.setPipeline(contactEdges.spec);
                    contactEdges.bindTo(pass.bind, { draw: stepOffset });
                    pass.dispatch.workgroupsIndirect(this.contactArgs, allContacts);
                });
                this.pairColors.record(frame, COLOR_ROUNDS);
                frame.clear(this.bodyOverflow);
                frame.compute('LCPFlow.buildLcp', (pass) => {
                    // Os contatos de sobra de cada corpo (a divisão de massa).
                    pass.bind.setPipeline(spareSplit.spec);
                    spareSplit.bindTo(pass.bind, { draw: stepOffset });
                    pass.dispatch.workgroupsIndirect(pairArgsBuffer, spareOffset);
                    // As linhas do solve: os pontos presos aos corpos, as massas e a partida a quente do passo
                    // anterior.
                    pass.bind.setPipeline(build.spec);
                    build.bindTo(pass.bind, { draw: stepOffset });
                    pass.dispatch.workgroupsIndirect(this.contactArgs, allContacts);
                });
                // A montagem já copiou os impulsos guardados para as linhas: a fatia atual recomeça e recebe os deste
                // passo no fim dele.
                frame.clear(warmCurrent);
            }
            // Os subpassos: a velocidade (gravidade, campos, amortecimento), as molas e as juntas, os contatos com a
            // correção de penetração, a posição, e os contatos de novo sem a correção (o relaxamento).
            for (let k = 0; k < this.substeps; k++) {
                const subRegion = step * perStep + 1 + k * SUBSTEP_REGIONS;
                const subOffset = [this.params.offset(subRegion)];
                frame.compute('LCPFlow.substep', (pass) => {
                    const each = (p: PreparedCompute, invocations: number): void => {
                        pass.bind.setPipeline(p.spec);
                        p.bindTo(pass.bind, { draw: subOffset });
                        pass.dispatch.invocations(invocations, WORKGROUP_SIZE.value);
                    };
                    const every = (p: PreparedCompute): void => {
                        pass.bind.setPipeline(p.spec);
                        p.bindTo(pass.bind, { draw: subOffset });
                        pass.dispatch.workgroupsIndirect(this.contactArgs, allContacts);
                    };
                    // Uma iteração dos contatos: as cores em ordem (cada par escreve os corpos dele), depois os pares
                    // da cor de sobra (Jacobi: os impulsos somam e são aplicados).
                    const sweep = (colored: PreparedCompute, spare: PreparedCompute): void => {
                        pass.bind.setPipeline(colored.spec);
                        for (let c = 0; c < RB_COLORS; c++) {
                            colored.bindTo(pass.bind, {
                                draw: [this.params.offset(subRegion + 1 + c)],
                            });
                            pass.dispatch.workgroupsIndirect(
                                pairArgsBuffer,
                                this.pairColors.argsOffset(c),
                            );
                        }
                        pass.bind.setPipeline(spare.spec);
                        spare.bindTo(pass.bind, { draw: subOffset });
                        pass.dispatch.workgroupsIndirect(pairArgsBuffer, spareOffset);
                        each(applyDelta, bodyCount);
                    };
                    pass.marker('LCPFlow.gravity');
                    each(gravity, bodyCount);
                    // As molas (uma invocação por mola; os impulsos somam e são aplicados) e as juntas (cor a cor, em
                    // passadas; as de sobra em sequência) entram na velocidade antes dos contatos do substep.
                    if (springs !== undefined) {
                        pass.marker('LCPFlow.springs');
                        each(springs, springCount);
                        each(applyDelta, bodyCount);
                    }
                    if (joints !== undefined && jointsSpare !== undefined) {
                        pass.marker('LCPFlow.joints');
                        for (let it = 0; it < JOINT_ITERATIONS; it++) {
                            pass.bind.setPipeline(joints.spec);
                            for (let c = 0; c < RB_COLORS; c++) {
                                joints.bindTo(pass.bind, {
                                    draw: [this.params.offset(subRegion + 1 + c)],
                                });
                                pass.dispatch.workgroupsIndirect(
                                    this.jointColors.args,
                                    this.jointColors.argsOffset(c),
                                );
                            }
                            pass.bind.setPipeline(jointsSpare.spec);
                            jointsSpare.bindTo(pass.bind, { draw: subOffset });
                            pass.dispatch.workgroups(1);
                        }
                    }
                    if (contacts) {
                        pass.marker('LCPFlow.warmApply');
                        every(warmApply);
                        each(applyDelta, bodyCount);
                        pass.marker('LCPFlow.solveContacts');
                        for (let it = 0; it < this.solveIters; it++)
                            sweep(solveColor, solveContacts);
                    }
                    pass.marker('LCPFlow.position');
                    each(position, bodyCount);
                    if (contacts) {
                        pass.marker('LCPFlow.relaxContacts');
                        for (let it = 0; it < this.relaxIters; it++)
                            sweep(relaxColor, relaxContacts);
                    }
                });
            }
            if (contacts)
                // A restituição e a gravação da partida a quente, ao fim do passo.
                frame.compute('LCPFlow.restitution', (pass) => {
                    pass.bind.setPipeline(restitution.spec);
                    restitution.bindTo(pass.bind, { draw: stepOffset });
                    pass.dispatch.workgroupsIndirect(this.contactArgs, allContacts);
                    pass.bind.setPipeline(applyDelta.spec);
                    applyDelta.bindTo(pass.bind, { draw: stepOffset });
                    pass.dispatch.invocations(bodyCount, WORKGROUP_SIZE.value);
                    pass.marker('LCPFlow.warmStore');
                    pass.bind.setPipeline(warmStore.spec);
                    warmStore.bindTo(pass.bind, { draw: stepOffset });
                    pass.dispatch.workgroupsIndirect(this.contactArgs, allContacts);
                });
            // O tempo de impacto do corpo rápido: o caminho do passo conferido por avanço conservador nos pares da fase
            // estreita, contra os planos e contra as superfícies; o fechamento corta o passo dele no toque.
            if (contacts)
                frame.compute('LCPFlow.toi', (pass) => {
                    if (finite > 0)
                        for (const c of TOI_CLASSES) {
                            const p = bound.compute(c.pipeline.id);
                            pass.bind.setPipeline(p.spec);
                            p.bindTo(pass.bind);
                            pass.dispatch.workgroupsIndirect(this.npArgs, c.offset);
                        }
                    if (planes > 0) {
                        pass.bind.setPipeline(toiPlane.spec);
                        toiPlane.bindTo(pass.bind);
                        pass.dispatch.invocations(shapes * planes, WORKGROUP_SIZE.value);
                    }
                    if (surfaces > 0) {
                        pass.bind.setPipeline(toiSurface.spec);
                        toiSurface.bindTo(pass.bind);
                        pass.dispatch.invocations(
                            (shapes - surfaces) * surfaces,
                            WORKGROUP_SIZE.value,
                        );
                    }
                });
            // As ilhas: os rótulos pelos pares em contato (rodadas com orçamento) e a marca das ilhas acordadas.
            frame.compute('LCPFlow.islands', (pass) => {
                pass.bind.setPipeline(islandBegin.spec);
                islandBegin.bindTo(pass.bind, { draw: stepOffset });
                pass.dispatch.invocations(bodyCount, WORKGROUP_SIZE.value);
                if (contacts || islandJoints !== undefined || islandSprings !== undefined)
                    for (let round = 0; round < ISLAND_ROUNDS; round++) {
                        // Cada metade da rodada lê a cópia dos rótulos feita antes dela.
                        pass.bind.setPipeline(islandCopy.spec);
                        islandCopy.bindTo(pass.bind, { draw: stepOffset });
                        pass.dispatch.invocations(bodyCount, WORKGROUP_SIZE.value);
                        if (contacts) {
                            pass.bind.setPipeline(islandLink.spec);
                            islandLink.bindTo(pass.bind, { draw: stepOffset });
                            pass.dispatch.workgroupsIndirect(this.contactArgs, allContacts);
                        }
                        // As juntas e as molas também ligam os corpos (leem a mesma cópia dos rótulos).
                        for (const [p, n] of [
                            [islandJoints, jointCount],
                            [islandSprings, springCount],
                        ] as const) {
                            if (p === undefined) continue;
                            pass.bind.setPipeline(p.spec);
                            p.bindTo(pass.bind, { draw: stepOffset });
                            pass.dispatch.invocations(n, WORKGROUP_SIZE.value);
                        }
                        pass.bind.setPipeline(islandCopy.spec);
                        islandCopy.bindTo(pass.bind, { draw: stepOffset });
                        pass.dispatch.invocations(bodyCount, WORKGROUP_SIZE.value);
                        pass.bind.setPipeline(islandJump.spec);
                        islandJump.bindTo(pass.bind, { draw: stepOffset });
                        pass.dispatch.invocations(bodyCount, WORKGROUP_SIZE.value);
                    }
                pass.bind.setPipeline(islandMark.spec);
                islandMark.bindTo(pass.bind, { draw: stepOffset });
                pass.dispatch.invocations(bodyCount, WORKGROUP_SIZE.value);
            });
            // O fechamento do passo: o sono, a mudança de bloco e a pose que o resto do quadro lê.
            run('LCPFlow.commit', commit, stepOffset, bodyCount);
        }
        // A fatia atual da partida a quente foi gravada: a série gira no próximo quadro.
        if (totalCol > 0) warm.written();
        // Pose de cada corpo vivo no seu Transform, na GPU (a composição da matriz vem depois, na fase transform).
        if (this.publishCount > 0)
            run('LCPFlow.publishPose', bound.compute('lcp_publish_pose'), [], this.publishCount);
    }

    /**
     * A coloração das juntas (spec 046, R11), gravada quando o pool delas mudou (por evento): as arestas das juntas e a
     * coloração do motor sobre elas.
     */
    private recordJointColors(frame: Frame, bound: BoundFlow<LCPSlots>): void {
        const edges = bound.pipelines.get(JOINT_EDGES.id);
        const count = bound.pipelines.get(JOINT_EDGE_COUNT.id);
        if (edges?.role !== 'compute' || !edges.ready || count?.role !== 'compute' || !count.ready)
            return;
        if (!this.jointColors.ready()) return;
        const region = [this.params.offset(0)];
        frame.compute('LCPFlow.jointEdges', (pass) => {
            pass.bind.setPipeline(count.spec);
            count.bindTo(pass.bind, { draw: region });
            pass.dispatch.workgroups(1);
            pass.bind.setPipeline(edges.spec);
            edges.bindTo(pass.bind, { draw: region });
            pass.dispatch.invocations(this.jointCapacity, WORKGROUP_SIZE.value);
        });
        if (this.jointColors.record(frame, COLOR_ROUNDS)) this.jointColorsDirty = false;
    }

    /**
     * As colorações acompanham as capacidades (por evento): a dos pares sobre as arestas dos contatos, a das juntas
     * sobre as delas; o resultado religado quando os buffers dele mudam.
     */
    private prepareColors(ctx: Ctx): void {
        if (this.contactsCapacity > 0 && this.bodyCapacity > 0) {
            const changed = this.pairColors.prepare({
                edges: this.own<StorageBufferSpec>('lcp_contact_edges'),
                count: this.counter,
                countWord: 0,
                edgeCapacity: this.contactsCapacity,
                vertexCapacity: this.bodyCapacity,
            });
            if (changed || !this.pairColorsBound) {
                this.pairColorsBound = true;
                ctx.bind(this.pairColors.resultSources());
            }
        }
        if (!this.jointsPrepared || this.bodyCapacity === 0) return;
        const changed = this.jointColors.prepare({
            edges: this.own<StorageBufferSpec>('lcp_joint_edges'),
            count: this.own<StorageBufferSpec>('lcp_joint_edge_count'),
            countWord: 0,
            edgeCapacity: this.jointCapacity,
            vertexCapacity: this.bodyCapacity,
        });
        if (changed || !this.jointColorsBound) {
            this.jointColorsBound = true;
            const result = this.jointColors.resultSources();
            ctx.bind(
                new Map<BindingKey, BindingSource>(
                    JOINT_READERS.flatMap((pipeline) =>
                        [...result].map(
                            ([resource, source]) => [{ pipeline, resource }, source] as const,
                        ),
                    ),
                ),
            );
        }
    }

    /** Prepara ou solta os pipelines das molas e das juntas pela presença dos pools delas. */
    private syncLinks(ctx: Ctx): void {
        this.linksDirty = false;
        const springs = ctx.bound.slots.springs !== undefined;
        const joints = ctx.bound.slots.joints !== undefined;
        if (springs !== this.springsPrepared) {
            this.springsPrepared = springs;
            if (springs) {
                ctx.prepare(SPRINGS);
                ctx.prepare(ISLAND_SPRINGS);
            } else {
                ctx.release(SPRINGS.id);
                ctx.release(ISLAND_SPRINGS.id);
            }
        }
        if (joints !== this.jointsPrepared) {
            this.jointsPrepared = joints;
            const linked = [
                JOINTS,
                JOINTS_SPARE,
                JOINT_PAIRS,
                ISLAND_JOINTS,
                JOINT_EDGES,
                JOINT_EDGE_COUNT,
            ];
            for (const p of linked) {
                if (joints) ctx.prepare(p);
                else ctx.release(p.id);
            }
            // Soltos, os programas das juntas perdem as fontes ligadas só a eles.
            this.jointColorsBound = false;
            this.jointColorsDirty = true;
            if (joints) this.prepareColors(ctx);
        }
    }

    /** Os pipelines das molas e das juntas seguem os pools delas: preparados quando existem, soltos quando somem. */
    private prepareLinks(ctx: Ctx): void {
        // Os pools das molas e das juntas entram e saem por evento (os slots).
        if (this.linksDirty) this.syncLinks(ctx);
        if (this.exemptDirty) this.sizeExempt(ctx);
    }

    /**
     * A tabela dos pares que não colidem acompanha a capacidade do pool das juntas (a C2 realoca): só quando um evento
     * marca (o slot das juntas, um pool realocado).
     */
    private sizeExempt(ctx: Ctx): void {
        this.exemptDirty = false;
        const capacity = ctx.bound.slots.joints?.capacity ?? 0;
        if (capacity > this.jointCapacity) {
            this.jointCapacity = capacity;
            this.lcpWork.work.refresh();
            ctx.bind(this.jointSources());
        }
        this.jointColorsDirty = true;
        this.prepareColors(ctx);
        let entries = EXEMPT_ENTRIES_MIN;
        const wanted = EXEMPT_ENTRIES_PER_JOINT * capacity;
        while (entries < wanted) entries *= 2;
        if (entries <= this.exemptEntries) return;
        this.exemptEntries = entries;
        this.lcpWork.work.refresh();
        ctx.bind(this.exemptSources());
    }

    /** Libera os kernels da grade hash (os buffers são do `LCPWork` e saem da cena com ele). */
    /**
     * Regrava, no registro de cada corpo rígido feito de um material, os campos que vêm dele (C22): o inverso da massa
     * (`pos.w`), a inércia inversa, o quique, o atrito, o amortecimento e, em `_rb_pad`, a resistência ao rolamento, o
     * atrito estático e as regras de combinação. A pose, a velocidade e o temporizador do sono (a GPU os avança) ficam.
     * Só quando um material muda — não a cada quadro.
     */
    private refreshMaterials(c: Ctx): void {
        const schema = LCPSchema;
        const at = (field: string): number => schema.offsetOf(field);
        const ranges: readonly (readonly [number, number])[] = [
            [at('pos') + 12, 4],
            [at('I_inv'), 16],
            [at('mat_props'), 16],
            [at('_rb_pad') + 4, 12],
        ];
        // Os corpos do pool do solver (um slot por corpo).
        const pool = c.bound.slots.bodies;
        for (let slot = 0; slot < pool.count; slot++) {
            const id = pool.entityAt(slot);
            if (id === undefined) continue;
            for (const r of this.world.resourcesOf(id)) {
                if (!(r instanceof RigidBody)) continue;
                const record = r.materialRecord();
                if (record === undefined) continue;
                const bytes = new Uint8Array(schema.pack(schema.applyDefaults(record)));
                for (const [offset, size] of ranges)
                    this.resources.writeNow(
                        r,
                        'body',
                        bytes.subarray(offset, offset + size),
                        offset,
                    );
            }
        }
    }

    override dispose(): void {
        this.stopListening();
        this.index.destroy();
        this.sweep.destroy();
        this.tree.destroy();
        this.pairColors.destroy();
        this.jointColors.destroy();
    }

    /**
     * A cena de colisão mudou (a revisão dela): as contagens e a forma da fase larga entram nos parâmetros.
     */
    private syncColliders(ctx: Ctx): void {
        const scene = ctx.bound.slots.collision.resource as CollisionScene;
        if (scene.revision !== this.seenCollision) {
            this.seenCollision = scene.revision;
            this.paramsDirty = true;
        }
    }

    /**
     * Pool de corpos ou de collider recriado: contatos refeitos do zero no próximo `framePrepare` (os atuais seguem
     * ligados até lá).
     */
    private onPoolReallocated(event: FlowEvent, ctx: Ctx): void {
        if (event.type !== 'poolReallocated') return;
        if (event.poolKey === this.bodiesPoolKey || COLLIDER_POOL_KEYS.includes(event.poolKey)) {
            this.contactsStale = true;
        }
        this.syncColliders(ctx);
    }

    private contactSources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [P.contacts, this.contacts],
            [P.contactsRead, this.contacts],
            [R.contacts, this.rows],
            [R.contactsRead, this.rows],
            [R.contactEdges, this.own<StorageBufferSpec>('lcp_contact_edges')],
        ]);
    }

    private bodySources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [R.bodyDelta, this.bodyDelta],
            [P.contactBodies, this.bodySplit],
            [R.bodyOverflow, this.bodyOverflow],
            [R.bodyOverflowRead, this.bodyOverflow],
            [R.islandLabel, this.islandLabel],
            [R.islandLabelRead, this.islandLabel],
            [R.islandAwake, this.islandAwake],
            [R.islandAwakeRead, this.islandAwake],
            [R.islandBefore, this.own<StorageBufferSpec>('lcp_island_before')],
            [R.bodySplit, this.bodySplit],
            [R.toi, this.toi],
            [R.toiRead, this.toi],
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
     * Quando um evento marca: contagens das formas, capacidades (contatos, warm start, buffers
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
                planes: 0,
                surfaces: 0,
                finite: 0,
                shapes: 0,
                surfacePairs: 0,
                meshPlanes: 0,
                meshPairs: 0,
            };
            return;
        }
        // As formas da cena: as que não são deste corpo são as outras de um par.
        const scene = ctx.bound.slots.collision.resource as CollisionScene;
        const shapes = scene.indexLayout.shapes;
        const planes = scene.count(PlaneCollider.schema.name);
        const surfaces = scene.count(SurfaceCollider.schema.name);
        const totalCol = shapes;
        // Regiões: por passo, uma do passo (dt do passo) e, por substep, a dele e uma por cor do solve.
        const perStep = 1 + this.substeps * SUBSTEP_REGIONS;
        const regions = steps * perStep;
        if (this.params.reserve(regions)) ctx.bind(new Map([[R.params, this.params.source()]]));
        // Buffers antes dos parâmetros: a capacidade da lista e da tabela entram em cada região.
        if (this.ensureContacts(bodyCount, totalCol)) ctx.bind(this.contactSources());
        if (this.ensureBodyBuffers(bodyCount)) ctx.bind(this.bodySources());
        this.prepareColors(ctx);
        const stepDt = time.stepDt;
        const accel = (
            bound.slots.gravity?.resource as GravityField | undefined
        )?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        for (let step = 0; step < steps; step++) {
            const base = step * perStep;
            this.writeParams(base, bodyCount, stepDt, stepDt, accel, step, 0, 0);
            // Em cada subpasso: a região dele e uma por cor do solve (a mesma, com a cor).
            for (let k = 0; k < this.substeps; k++)
                for (let c = 0; c < SUBSTEP_REGIONS; c++)
                    this.writeParams(
                        base + 1 + k * SUBSTEP_REGIONS + c,
                        bodyCount,
                        stepDt / this.substeps,
                        stepDt,
                        accel,
                        step,
                        k + 1,
                        Math.max(0, c - 1),
                    );
        }
        this.params.flush(regions);
        this.gravityReach =
            Math.hypot(accel[0] ?? 0, accel[1] ?? 0, accel[2] ?? 0) * stepDt * stepDt;
        this.prepareBroadphase(ctx, bodyCount, steps);
        this.work = {
            bodyCount,
            totalCol,
            planes,
            surfaces,
            finite: shapes - planes - surfaces,
            shapes,
            surfacePairs: (shapes - surfaces) * surfaces,
            meshPlanes: surfaces * planes,
            meshPairs: surfaces * surfaces,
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
            // Os contatos são procurados uma vez por passo: a margem é a do passo inteiro, mais o quanto a gravidade
            // aproxima as formas nele.
            substeps: 1,
            margin_scale: BROADPHASE_MARGIN_SCALE,
            skin: BROADPHASE_SKIN + this.gravityReach,
            axis: scene.sweepAxis,
            max_contacts: this.contactsCapacity,
            predictive: 1,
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

    /** As listas de pares, uma faixa por classe (`bodyCount × maxPairsPerBody` cada); devolve se recriou. */
    private ensurePairs(bodyCount: number): boolean {
        const capacity = Math.max(64, bodyCount * this.maxPairsPerBody);
        if (this.pairCapacity > 0 && this.pairCapacity >= capacity) return false;
        let c = Math.max(64, this.pairCapacity);
        while (c < capacity) c *= 2;
        this.pairCapacity = c;
        this.lcpWork.work.refresh();
        return true;
    }

    private jointSources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [R.jointEdges, this.own<StorageBufferSpec>('lcp_joint_edges')],
            [R.jointEdgeCount, this.own<StorageBufferSpec>('lcp_joint_edge_count')],
        ]);
    }

    private exemptSources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [P.exempt, this.exempt],
            [P.exemptRead, this.exempt],
        ]);
    }

    private broadphaseSources(): Sources {
        return new Map<BindingKey, BindingSource>([
            [P.list, this.pairs],
            [P.listRead, this.pairs],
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
     * `stepDt / substeps` nos substeps), `dt_frame` = `stepDt`, as capacidades, o passo, a posição dentro dele e a cor
     * que a região resolve.
     */
    private writeParams(
        region: number,
        bodyCount: number,
        iterationDt: number,
        stepDt: number,
        accel: readonly number[],
        step: number,
        substep: number,
        color: number,
    ): void {
        this.params.write(region, {
            gravity: [accel[0] ?? 0, accel[1] ?? -9.81, accel[2] ?? 0, iterationDt],
            body_count: bodyCount,
            max_contacts: this.contactsCapacity,
            substep,
            step,
            dt_frame: stepDt,
            penetration_slop: CONTACT_SLOP,
            contact_hertz: CONTACT_HERTZ,
            contact_damping: CONTACT_DAMPING,
            push_limit: CONTACT_PUSH_LIMIT,
            restitution_threshold: 0.5,
            sleep_lin_threshold: BODY_SLEEP_SPEED.value,
            warm_start_factor: 1.0,
            warm_capacity: this.warmCapacity,
            substeps: this.substeps,
            field_density: 0,
            color,
        });
    }

    private pairOverflowWarned = false;

    /** Avisa (uma vez) quando a broadphase encontrou mais pares candidatos que a capacidade das listas. */
    protected reportPairOverflow(overflow: number): void {
        if (overflow === 0 || this.pairOverflowWarned) return;
        this.pairOverflowWarned = true;
        console.warn(
            `[LCPFlow] ${overflow} pares candidatos acima da capacidade (${this.pairCapacity} por classe) foram `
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
