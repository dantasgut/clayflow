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
} from '../../gpu/shaders/math';
import { stepClock } from '../../gpu/shaders/stepClock';
import rbClockSource from '../../gpu/wgsl/kernels/rb_clock.wgsl?raw';
import rbPredictSource from '../../gpu/wgsl/kernels/rb_predict.wgsl?raw';
import rbBuildLcpSource from '../../gpu/wgsl/kernels/rb_build_lcp.wgsl?raw';
import rbSolveLcpSource from '../../gpu/wgsl/kernels/rb_solve_lcp.wgsl?raw';
import rbContactAccumulateSource from '../../gpu/wgsl/kernels/rb_contact_accumulate.wgsl?raw';
import rbLcpCommitSource from '../../gpu/wgsl/kernels/rb_lcp_commit.wgsl?raw';
import rbPublishPoseSource from '../../gpu/wgsl/kernels/rb_publish_pose.wgsl?raw';
import rbJointsSource from '../../gpu/wgsl/kernels/rb_joints.wgsl?raw';
import rbJointPairsSource from '../../gpu/wgsl/kernels/rb_joint_pairs.wgsl?raw';
import rbJointsMainSource from '../../gpu/wgsl/kernels/rb_joints_main.wgsl?raw';
import rbSpringsMainSource from '../../gpu/wgsl/kernels/rb_springs_main.wgsl?raw';
import rbReactionMainSource from '../../gpu/wgsl/kernels/rb_reaction_main.wgsl?raw';
import { JointConstraint } from '../constraints/JointConstraint';
import { SpringConstraint } from '../constraints/SpringConstraint';
import { fixedPoint, poolLive } from '../../gpu/compute/shaders';
import { Transform } from '../../scene/Transform';
import { PosePublishParamsSchema, RigidPoseInstanceSchema, RigidPoseSchema } from '../schemas/pose';
import { LCPSchema } from '../../physics/bodies/schemas/LCPSchema';
import { CollisionContactSchema } from '../collision/schemas';
import { collisionPairExempt, collisionPairResources } from './collision';
import { RBSimParamsSchema } from '../../physics/schemas/simParams';
import {
    RBBodyCorrectionSchema,
    RBBodyDeltaSchema,
    RBContactSchema,
    RBWarmEntrySchema,
} from '../../physics/schemas/simState';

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
    warmTable: stageBuffer('warm_table', 'read_write', { schema: RBWarmEntrySchema, array: true }),
    /** Contatos por corpo no substep, leitura (montagem, solve). */
    bodySplit: stageBuffer('body_split', 'read', u32s),
    /** Viés por contato, escrita (montagem). */
    bVec: stageBuffer('b_vec', 'read_write', { wgsl: 'f32', array: true }),
    /** Viés por contato, leitura (solve). */
    bVecRead: stageBuffer('b_vec', 'read', { wgsl: 'f32', array: true }),
    /** Somas Δv/Δω por corpo do solve (ponto fixo). */
    bodyDelta: stageBuffer('body_delta', 'read_write', { schema: RBBodyDeltaSchema, array: true }),
    /** Correção posicional e contatos por corpo (ponto fixo). */
    bodyCorrection: stageBuffer('body_correction', 'read_write', {
        schema: RBBodyCorrectionSchema,
        array: true,
    }),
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

/** As molas entre corpos rígidos (P4): o pool `SpringConstraint` (slot `springs`), uma a uma. */
export const rbSprings = wgslModule({
    name: 'rb_springs_main',
    source: rbSpringsMainSource,
    requires: [
        rbJointCommon,
        stageBuffer(
            'rb_springs',
            'read',
            { schema: SpringConstraint.schema, array: true },
            { slot: 'springs' },
        ),
        stageBuffer('rb_spring_live', 'read', u32s, { slot: 'springs', part: 'live' }),
    ],
});

/** As juntas entre corpos rígidos (P4): o pool `JointConstraint` (slot `joints`), uma a uma. */
export const rbJoints = wgslModule({
    name: 'rb_joints_main',
    source: rbJointsMainSource,
    requires: [
        rbJointCommon,
        stageBuffer(
            'rb_joints_pool',
            'read',
            { schema: JointConstraint.schema, array: true },
            { slot: 'joints' },
        ),
        stageBuffer('rb_joint_live', 'read', u32s, { slot: 'joints', part: 'live' }),
    ],
});

/**
 * Os pares de corpos ligados por junta (spec 046, R6): a tabela dos pares que não colidem, refeita das juntas vivas.
 */
export const rbJointPairs = wgslModule({
    name: 'rb_joint_pairs',
    source: rbJointPairsSource,
    requires: [
        collisionPairExempt,
        poolLive,
        stageBuffer(
            'rb_joints_pool',
            'read',
            { schema: JointConstraint.schema, array: true },
            { slot: 'joints' },
        ),
        stageBuffer('rb_joint_live', 'read', u32s, { slot: 'joints', part: 'live' }),
        collisionPairResources.exempt,
    ],
});

/** Predição e gravidade por substep. */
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
    ],
    structs: [LCPSchema, RBSimParamsSchema],
});

/** Montagem das linhas do LCP (Delassus, viés). */
export const rbBuildLcp = wgslModule({
    name: 'rb_build_lcp',
    source: rbBuildLcpSource,
    requires: [
        positionBlock,

        quat,
        rigidInertia,
        lcp,
        lcpState,
        xpbd,
        NONE.module,
        WORKGROUP_SIZE.module,
        R.params,
        rbClock,
        R.bodiesRead,
        R.contacts,
        collisionPairResources.contactsRead,
        R.warmTable,
        R.bVec,
        R.counter,
        R.bodySplit,
    ],
    structs: [
        LCPSchema,
        RBSimParamsSchema,
        RBContactSchema,
        RBWarmEntrySchema,
        CollisionContactSchema,
    ],
});

/** Solve Jacobi paralelo (warm start, iteração por contato, aplicação por corpo, gravação do warm start). */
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
        R.bVecRead,
        R.counter,
        R.warmTable,
        R.bodyDelta,
        R.bodySplit,
    ],
    structs: [LCPSchema, RBSimParamsSchema, RBContactSchema, CollisionContactSchema],
});

/** Correção posicional acumulada por corpo. */
export const rbContactAccumulate = wgslModule({
    name: 'rb_contact_accumulate',
    source: rbContactAccumulateSource,
    requires: [
        lcpState,
        fixedPoint,
        NONE.module,
        WORKGROUP_SIZE.module,
        R.params,
        R.contactsRead,
        collisionPairResources.contactsRead,
        R.counter,
        R.bodyCorrection,
    ],
    structs: [RBSimParamsSchema, RBContactSchema, CollisionContactSchema],
});

/** Commit do passo. */
export const rbLcpCommit = wgslModule({
    name: 'rb_lcp_commit',
    source: rbLcpCommitSource,
    requires: [
        positionBlock,

        quat,
        lcp,
        xpbd,
        lcpState,
        fixedPoint,
        WORKGROUP_SIZE.module,
        R.params,
        R.bodies,
        R.bodyCorrection,
    ],
    structs: [LCPSchema, RBSimParamsSchema, RBContactSchema],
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
        rigidInertia,
        WORKGROUP_SIZE.module,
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
