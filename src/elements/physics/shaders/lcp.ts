import { KinematicTargetSchema } from '../bodies/KinematicControl';
import { REACTION_SCALE, REACTION_STRIDE } from '../bodies/schemas/RigidReactionSchema';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import {
    wgslResource,
    type ResourceProvider,
    type WgslResource,
    type WgslResourceType,
} from '../../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { fieldAccelReady, fieldPointTypes } from './fields';
import {
    positionBlock,
    lcp,
    lcpState,
    linalg,
    quat,
    rigidInertia,
    xpbd,
    hashAddress,
    colliderSet,
    materialCombine,
} from '../../gpu/shaders/math';
import { stepClock } from '../../gpu/shaders/stepClock';
import rbClockSource from '../../gpu/wgsl/kernels/rb_clock.wgsl?raw';
import rbPredictSource from '../../gpu/wgsl/kernels/rb_predict.wgsl?raw';
import rbWarmSource from '../../gpu/wgsl/math/rb_warm.wgsl?raw';
import rbJointEdgesSource from '../../gpu/wgsl/kernels/rb_joint_edges.wgsl?raw';
import rbIslandJointsSource from '../../gpu/wgsl/kernels/rb_island_joints.wgsl?raw';
import rbIslandSpringsSource from '../../gpu/wgsl/kernels/rb_island_springs.wgsl?raw';
import rbContactEdgesSource from '../../gpu/wgsl/kernels/rb_contact_edges.wgsl?raw';
import rbColorLayoutSource from '../../gpu/wgsl/math/rb_color_layout.wgsl?raw';
import islandLabelSource from '../../gpu/wgsl/kernels/island_label.wgsl?raw';
import rbBuildLcpSource from '../../gpu/wgsl/kernels/rb_build_lcp.wgsl?raw';
import rbSolveLcpSource from '../../gpu/wgsl/kernels/rb_solve_lcp.wgsl?raw';
import rbLcpCommitSource from '../../gpu/wgsl/kernels/rb_lcp_commit.wgsl?raw';
import rbToiSource from '../../gpu/wgsl/kernels/rb_toi.wgsl?raw';
import rbToiSurfaceSource from '../../gpu/wgsl/kernels/rb_toi_surface.wgsl?raw';
import rbPublishPoseSource from '../../gpu/wgsl/kernels/rb_publish_pose.wgsl?raw';
import rbJointsSource from '../../gpu/wgsl/kernels/rb_joints.wgsl?raw';
import rbJointPairsSource from '../../gpu/wgsl/kernels/rb_joint_pairs.wgsl?raw';
import rbJointsMainSource from '../../gpu/wgsl/kernels/rb_joints_main.wgsl?raw';
import rbSpringsMainSource from '../../gpu/wgsl/kernels/rb_springs_main.wgsl?raw';
import rbReactionMainSource from '../../gpu/wgsl/kernels/rb_reaction_main.wgsl?raw';
import { JointConstraint } from '../constraints/JointConstraint';
import { SpringConstraint } from '../constraints/SpringConstraint';
import {
    fixedPoint,
    graphColorRoundsLayout,
    graphColorRoundsResources as G,
    poolLive,
} from '../../gpu/compute/shaders';
import { Transform } from '../../scene/Transform';
import { PosePublishParamsSchema, RigidPoseInstanceSchema, RigidPoseSchema } from '../schemas/pose';
import { LCPSchema } from '../../physics/bodies/schemas/LCPSchema';
import { CollisionContactSchema } from '../collision/schemas';
import {
    collisionNarrow,
    collisionPairExempt,
    collisionPairResources,
    collisionSamples,
    gjk,
} from './collision';
import { RBSimParamsSchema } from '../../physics/schemas/simParams';
import {
    RBBodyDeltaSchema,
    RBContactSchema,
    RBWarmEntrySchema,
} from '../../physics/schemas/simState';
import { BODY_SLEEP_TIME, bodySleepResources } from '../sleep/shaders';
import { BodySleepRequestSchema } from '../bodies/schemas/BodyRecordSchema';
import { componentLabel } from './componentLabel';
import { timeResource } from '../../scene/resources';

// Kernels do LCP de corpos rígidos (spec 004: contatos compactados, solve Jacobi paralelo, manifold de caixas).

/** Buffer de storage do estágio (privado do `LCPFlow`, salvo `provider`). */
function stageBuffer(
    name: string,
    access: 'read' | 'read_write',
    type: WgslResourceType,
    provider: ResourceProvider = 'private',
): WgslResource {
    return wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider,
    });
}

/** Uniform fixo do estágio (privado do `LCPFlow`). */
function stageUniform(name: string, type: WgslResourceType): WgslResource {
    return wgslResource({
        name,
        binding: { uniform: true },
        type,
        frequency: 'stage',
        provider: 'private',
    });
}

const u32s = { wgsl: 'u32', array: true } as const;
const atomicU32s = { wgsl: 'atomic<u32>', array: true } as const;
const bodiesType = { schema: LCPSchema, array: true } as const;

/**
 * Recursos do LCP (spec 031). `rb_params` é a região de `RBSimParams` da iteração (offset dinâmico, `draw`); os corpos
 * vêm do slot `bodies`; poses e lista de publicação, do slot `poses`; o resto é privado do `LCPFlow` (`stage`). Mesmo
 * nome com acesso ou tipo diferente entre kernels = recursos distintos.
 */
export const lcpResources = Object.freeze({
    params: wgslResource({
        name: 'rb_params',
        binding: { uniform: true },
        type: { schema: RBSimParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    /** Corpos (pool do `bodyType`), escrita: predict, narrowphase, solve, commit. */
    bodies: stageBuffer('bodies', 'read_write', bodiesType, { slot: 'bodies' }),
    /** Corpos, leitura: broadphase, montagem, publicação da pose. */
    bodiesRead: stageBuffer('bodies', 'read', bodiesType, { slot: 'bodies' }),
    /** Lista compactada de contatos, escrita (narrowphase, montagem, solve). */
    contacts: stageBuffer('contacts', 'read_write', { schema: RBContactSchema, array: true }),
    /** Lista compactada de contatos, leitura (correção posicional). */
    contactsRead: stageBuffer('contacts', 'read', { schema: RBContactSchema, array: true }),
    /** Contador da lista lido como `u32` (`[0]` = contatos reservados). */
    counter: stageBuffer('contact_counter', 'read', u32s),
    /** Tabela de warm start (duas regiões por paridade do carimbo). */
    /**
     * A tabela de partida a quente: a série do canal temporal (slot `warm`), a fatia atual (escrita) e a anterior (lida,
     * em palavras).
     */
    warmTable: wgslResource({
        name: 'warm_table',
        binding: { storage: 'read_write' },
        type: { schema: RBWarmEntrySchema, array: true },
        frequency: 'stage',
        provider: { slot: 'warm', lag: 0 },
    }),
    warmPrevious: wgslResource({
        name: 'warm_previous',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'warm', lag: 1 },
    }),
    /** Contatos por corpo no substep, leitura (montagem, solve). */
    bodySplit: stageBuffer('body_split', 'read', u32s),
    /**
     * A ordem por cores (spec 046, R11; a coloração é a do motor, `GraphColorRounds`): as arestas dos pares e das juntas
     * que ela lê, a contagem das das juntas, os argumentos do despacho que percorre os contatos do passo e os contatos
     * de sobra por corpo (a divisão de massa).
     */
    contactEdges: stageBuffer('rb_contact_edges', 'read_write', { wgsl: 'vec4u', array: true }),
    jointEdges: stageBuffer('rb_joint_edges', 'read_write', { wgsl: 'vec4u', array: true }),
    jointEdgeCount: stageBuffer('rb_joint_edge_count', 'read_write', u32s),
    contactArgs: stageBuffer('rb_contact_args', 'read_write', { wgsl: 'vec4u', array: true }),
    bodyOverflow: stageBuffer('rb_body_overflow', 'read_write', atomicU32s),
    bodyOverflowRead: stageBuffer('rb_body_overflow_read', 'read', u32s),
    /** O tempo de impacto de cada corpo rápido no passo (spec 046, R9): o maior 1 − t, em bits de `f32` (0: nenhum). */
    toi: stageBuffer('rb_toi', 'read_write', atomicU32s),
    toiRead: stageBuffer('rb_toi_read', 'read', u32s),
    /** As ilhas (spec 046, R12): o rótulo de cada corpo e a marca de ilha acordada, por rótulo. */
    islandLabel: stageBuffer('rb_island_label', 'read_write', atomicU32s),
    islandLabelRead: stageBuffer('rb_island_label_read', 'read', u32s),
    islandAwake: stageBuffer('rb_island_awake', 'read_write', atomicU32s),
    islandBefore: stageBuffer('rb_island_before', 'read_write', u32s),
    islandAwakeRead: stageBuffer('rb_island_awake_read', 'read', u32s),
    /** Somas Δv/Δω por corpo do solve (ponto fixo). */
    bodyDelta: stageBuffer('body_delta', 'read_write', { schema: RBBodyDeltaSchema, array: true }),
    /** Publicação da pose: registros `RigidPose` e lista dos vivos (slot `poses`), `Transform` e parâmetros. */
    poses: stageBuffer(
        'poses',
        'read',
        { schema: RigidPoseSchema, array: true },
        {
            slot: 'poses',
            part: 'records',
        },
    ),
    poseList: stageBuffer(
        'pose_list',
        'read',
        { schema: RigidPoseInstanceSchema, array: true },
        { slot: 'poses', part: 'instances' },
    ),
    transforms: stageBuffer(
        'transforms',
        'read_write',
        { schema: Transform.schema, array: true },
        { pool: Transform.schema.name },
    ),
    publish: stageUniform('publish', { schema: PosePublishParamsSchema }),
});

const R = lcpResources;

/** O carimbo do substep e o tempo dos campos de cada região dos parâmetros, pelo relógio da cena (spec 042). */
export const rbClock = wgslModule({
    name: 'rb_clock',
    source: rbClockSource,
    requires: [stepClock, R.params],
});

/** As funções comuns das molas e das juntas (P4). */
const rbJointCommon = wgslModule({
    name: 'rb_joints',
    source: rbJointsSource,
    requires: [positionBlock, quat, rigidInertia, linalg, poolLive, R.params, R.bodies],
    structs: [LCPSchema, RBSimParamsSchema],
});

/** As cores do solve: o teto, a cor de sobra e o formato do estado das cores. */
const rbColorLayout = wgslModule({ name: 'rb_color_layout', source: rbColorLayoutSource });

const springsPool = stageBuffer(
    'rb_springs',
    'read',
    { schema: SpringConstraint.schema, array: true },
    { slot: 'springs' },
);
const springLive = stageBuffer('rb_spring_live', 'read', u32s, { slot: 'springs', part: 'live' });
const jointsPool = stageBuffer(
    'rb_joints_pool',
    // O solve escreve a carga do subpasso e a ruptura da junta (spec 045, T092).
    'read_write',
    { schema: JointConstraint.schema, array: true },
    { slot: 'joints' },
);
const jointLive = stageBuffer('rb_joint_live', 'read', u32s, { slot: 'joints', part: 'live' });

/**
 * As molas entre corpos rígidos (P4): o pool `SpringConstraint` (slot `springs`), uma invocação por mola; os impulsos
 * somam nos corpos em ponto fixo.
 */
export const rbSprings = wgslModule({
    name: 'rb_springs_main',
    source: rbSpringsMainSource,
    requires: [
        rbJointCommon,
        lcpState,
        fixedPoint,
        WORKGROUP_SIZE.module,
        springsPool,
        springLive,
        R.bodyDelta,
    ],
    structs: [RBBodyDeltaSchema],
});

/** As juntas entre corpos rígidos (P4): o pool `JointConstraint` (slot `joints`), cor a cor e as de sobra. */
export const rbJoints = wgslModule({
    name: 'rb_joints_main',
    source: rbJointsMainSource,
    requires: [
        // O relógio: a marca do subpasso da carga das juntas que quebram (spec 045, T092).
        timeResource,
        rbJointCommon,
        rbColorLayout,
        WORKGROUP_SIZE.module,
        graphColorRoundsLayout,
        jointsPool,
        G.stateRead,
        G.orderRead,
    ],
});

/** As arestas das juntas para a coloração (spec 046, R11): uma por junta do pool, e a contagem delas. */
export const rbJointEdges = wgslModule({
    name: 'rb_joint_edges_kernels',
    source: rbJointEdgesSource,
    requires: [
        poolLive,
        NONE.module,
        WORKGROUP_SIZE.module,
        R.params,
        R.bodiesRead,
        jointsPool,
        jointLive,
        R.jointEdges,
        R.jointEdgeCount,
    ],
    structs: [LCPSchema, RBSimParamsSchema],
});

/** A rotulagem das ilhas: a conta comum por componente conexo sobre os rótulos dos corpos. */
const rbLabel = componentLabel('rb', R.islandLabel, R.islandBefore);

/** As juntas e as molas ligam os corpos nas ilhas (spec 046, R12): uma meia rodada do rótulo para cada pool. */
export const rbIslandJoints = wgslModule({
    name: 'rb_island_joints',
    source: rbIslandJointsSource,
    requires: [
        poolLive,
        WORKGROUP_SIZE.module,
        R.params,
        R.bodiesRead,
        jointsPool,
        jointLive,
        R.islandLabel,
        R.islandBefore,
        rbLabel,
    ],
    structs: [LCPSchema, RBSimParamsSchema],
});
export const rbIslandSprings = wgslModule({
    name: 'rb_island_springs',
    source: rbIslandSpringsSource,
    requires: [
        poolLive,
        WORKGROUP_SIZE.module,
        R.params,
        R.bodiesRead,
        springsPool,
        springLive,
        R.islandLabel,
        R.islandBefore,
        rbLabel,
    ],
    structs: [LCPSchema, RBSimParamsSchema],
});

/**
 * Os pares de corpos ligados por junta (spec 046, R6): a tabela dos pares que não colidem, refeita das juntas vivas.
 */
export const rbJointPairs = wgslModule({
    name: 'rb_joint_pairs',
    source: rbJointPairsSource,
    requires: [collisionPairExempt, poolLive, jointsPool, jointLive, collisionPairResources.exempt],
});

/** O começo do passo e a integração de cada subpasso (a velocidade e a posição). */
/** Os alvos dos corpos cinemáticos (spec 045, T049; pool `KinematicTarget`, da CPU). */
const rbKinematicTargets = wgslResource({
    name: 'rb_kinematic_targets',
    binding: { storage: 'read' },
    type: { schema: KinematicTargetSchema, array: true },
    frequency: 'stage',
    provider: { pool: KinematicTargetSchema.name },
});

export const rbPredict = wgslModule({
    name: 'rb_predict',
    source: rbPredictSource,
    requires: [
        positionBlock,

        quat,
        rigidInertia,
        lcp,
        fieldPointTypes,
        fieldAccelReady,
        WORKGROUP_SIZE.module,
        R.params,
        rbClock,
        R.bodies,
        rbKinematicTargets,
    ],
    structs: [LCPSchema, RBSimParamsSchema, KinematicTargetSchema],
});

/** A busca e a gravação na tabela de partida a quente (a identidade inteira do contato confere). */
const rbWarm = wgslModule({
    name: 'rb_warm',
    source: rbWarmSource,
    requires: [lcpState, R.warmTable, R.warmPrevious],
    structs: [RBWarmEntrySchema],
});

/**
 * As arestas dos pares em contato para a coloração (spec 046, R11): os argumentos do despacho dos contatos do passo,
 * uma aresta por contato e, depois da coloração, os contatos de sobra por corpo.
 */
export const rbContactEdges = wgslModule({
    name: 'rb_contact_edges_kernels',
    source: rbContactEdgesSource,
    requires: [
        graphColorRoundsLayout,
        rbColorLayout,
        hashAddress,
        NONE.module,
        WORKGROUP_SIZE.module,
        R.params,
        R.bodiesRead,
        collisionPairResources.contactsRead,
        R.counter,
        R.contactEdges,
        R.contactArgs,
        G.stateRead,
        G.orderRead,
        R.bodyOverflow,
    ],
    structs: [LCPSchema, RBSimParamsSchema, CollisionContactSchema],
});

/** A montagem das linhas do solve, uma vez por passo (os pontos presos aos corpos, as massas, a partida a quente). */
export const rbBuildLcp = wgslModule({
    name: 'rb_build_lcp',
    source: rbBuildLcpSource,
    requires: [
        positionBlock,

        quat,
        rigidInertia,
        lcp,
        lcpState,
        materialCombine,
        xpbd,
        NONE.module,
        WORKGROUP_SIZE.module,
        R.params,
        rbClock,
        R.bodiesRead,
        R.contacts,
        collisionPairResources.contactsRead,
        rbWarm,
        R.counter,
        rbColorLayout,
        G.colorRead,
    ],
    structs: [
        LCPSchema,
        RBSimParamsSchema,
        RBContactSchema,
        RBWarmEntrySchema,
        CollisionContactSchema,
    ],
});

/**
 * O solve Jacobi paralelo: a partida a quente e as iterações de cada subpasso (com e sem a correção de penetração), a
 * restituição e a gravação da partida a quente ao fim do passo.
 */
export const rbSolveLcp = wgslModule({
    name: 'rb_solve_lcp',
    source: rbSolveLcpSource,
    requires: [
        positionBlock,

        quat,
        rigidInertia,
        linalg,
        lcp,
        xpbd,
        lcpState,
        fixedPoint,
        NONE.module,
        WORKGROUP_SIZE.module,
        R.params,
        rbClock,
        R.bodies,
        R.contacts,
        collisionPairResources.contactsRead,
        R.counter,
        rbWarm,
        R.bodyDelta,
        rbColorLayout,
        graphColorRoundsLayout,
        R.bodyOverflowRead,
        G.stateRead,
        G.orderRead,
    ],
    structs: [LCPSchema, RBSimParamsSchema, RBContactSchema, CollisionContactSchema],
});

/** As ilhas: o rótulo de cada corpo pelos pares em contato, o tempo parado, o pedido do autor e a marca de ilha acordada. */
export const rbIsland = wgslModule({
    name: 'island_label',
    source: islandLabelSource,
    requires: [
        BODY_SLEEP_TIME.module,
        NONE.module,
        WORKGROUP_SIZE.module,
        R.params,
        R.bodies,
        collisionPairResources.contactsRead,
        R.counter,
        R.bodySplit,
        R.islandLabel,
        R.islandAwake,
        R.islandBefore,
        rbLabel,
        bodySleepResources.requests,
    ],
    structs: [LCPSchema, RBSimParamsSchema, CollisionContactSchema, BodySleepRequestSchema],
});

/** O fechamento do passo: o sono, a mudança de bloco e a pose que o resto do quadro lê. */
export const rbLcpCommit = wgslModule({
    name: 'rb_lcp_commit',
    source: rbLcpCommitSource,
    requires: [
        positionBlock,
        WORKGROUP_SIZE.module,
        quat,
        R.params,
        R.bodies,
        R.islandLabelRead,
        R.islandAwakeRead,
        R.toiRead,
    ],
    structs: [LCPSchema, RBSimParamsSchema],
});

/**
 * O tempo de impacto do corpo rápido (spec 046, R9): o avanço conservador nos pares das listas da fase estreita e
 * contra os planos, no fim do passo.
 */
export const rbToi = wgslModule({
    name: 'rb_toi_kernels',
    source: rbToiSource,
    requires: [collisionNarrow, gjk, quat, WORKGROUP_SIZE.module, R.toi],
});

/** O tempo de impacto do corpo rápido contra o colisor de superfície (os pontos de amostra no campo). */
export const rbToiSurface = wgslModule({
    name: 'rb_toi_surface',
    source: rbToiSurfaceSource,
    requires: [rbToi, collisionSamples, colliderSet],
});

/** Publicação da pose de cada corpo no seu `Transform` (spec 007, fim do readback). */
export const rbPublishPose = wgslModule({
    name: 'rb_publish_pose',
    source: rbPublishPoseSource,
    requires: [
        quat,
        WORKGROUP_SIZE.module,
        R.bodiesRead,
        R.poses,
        R.poseList,
        R.transforms,
        R.publish,
    ],
    structs: [
        LCPSchema,
        RigidPoseSchema,
        RigidPoseInstanceSchema,
        Transform.schema,
        PosePublishParamsSchema,
    ],
});

/**
 * A reação de quem toca os corpos rígidos (P7; `RigidReactionFlow`): os corpos (slot `bodies`) e as somas dos impulsos
 * por corpo (slot `sums`, o pool `RigidReaction`).
 */
export const rigidReaction = wgslModule({
    name: 'rb_reaction_main',
    source: rbReactionMainSource,
    requires: [
        quat,
        REACTION_SCALE.module,
        REACTION_STRIDE.module,
        rigidInertia,
        WORKGROUP_SIZE.module,
        timeResource,
        stageBuffer(
            'reaction_bodies',
            'read_write',
            { schema: LCPSchema, array: true },
            { slot: 'bodies' },
        ),
        stageBuffer(
            'reaction_sums',
            'read_write',
            { wgsl: 'atomic<i32>', array: true },
            { slot: 'sums' },
        ),
    ],
    structs: [LCPSchema],
});
