import { KinematicLocalSchema, KinematicTargetSchema } from '../bodies/KinematicControl';
import { bodySleeping } from '../sleep/shaders';
import { FieldType } from '../../../scene/descriptors/FieldType';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { poolLive, spatialHash } from '../../gpu/compute/shaders';
import { contactReaction, positionBlock, triangleClosest } from '../../gpu/shaders/math';
import { stepClock } from '../../gpu/shaders/stepClock';
import positionCollideSource from '../../gpu/wgsl/kernels/position_collide.wgsl?raw';
import positionPredictSource from '../../gpu/wgsl/kernels/position_predict.wgsl?raw';
import positionVelocitySource from '../../gpu/wgsl/kernels/position_velocity.wgsl?raw';
import softSelfContactSource from '../../gpu/wgsl/kernels/soft_self_contact.wgsl?raw';
import softBodyMomentumSource from '../../gpu/wgsl/kernels/soft_body_momentum.wgsl?raw';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
import { XPBDFaceSchema } from '../bodies/schemas/SoftFaceSchema';
import { bodyMaterial, bodyRecord } from '../material/shaders';
import { quat } from '../../gpu/shaders/math';
import { fieldAccelReady, fieldPointTypes } from './fields';

// As fases comuns dos corpos resolvidos por posição (XPBD e FEM; spec 045, R4): a predição, a colisão e a velocidade, as
// mesmas nos dois, escritas contra o slot `bodies` (as partículas e os nós têm o mesmo layout) e os parâmetros do passo no slot
// `work` (`PositionStep`). Cada solver declara os pipelines e dispara no seu estágio.

/** O id do descritor dos parâmetros do passo no Resource de trabalho do estágio. */
export const POSITION_STEP_PARAMS = 'position_step';

/** Os parâmetros de uma iteração das fases comuns (uniform `position_step`, uma região por iteração). */
export const PositionStepParamsSchema = new StructSchema(
    'PositionStepParams',
    {
        gravity: FieldType.vec3f,
        /** Substeps por passo: a duração de um sai do relógio da cena (`time_substep_dt`, spec 042). */
        substeps: FieldType.u32,
        /** A âncora do domínio das partículas (spec 044): o bloco de que as posições são locais. */
        anchor: FieldType.vec4i,
        /** Partículas (ou nós) do pool. */
        count: FieldType.u32,
        /** O raio de colisão contra os colliders (m). */
        radius: FieldType.f32,
        /**
         * A iteração do quadro desta região: o tempo simulado que as funções dos campos recebem (spec 009) sai dela e do
         * relógio da cena (`time_substep`).
         */
        iteration: FieldType.u32,
        /** Densidade do corpo para os campos (empuxo); 0 = sem densidade (spec 009). */
        field_density: FieldType.f32,
    },
    { addressSpace: 'uniform' },
);

/** Os recursos das fases comuns: os parâmetros da iteração, o pool do slot `bodies` e o bitset de vivos dele. */
export const positionStepResources = Object.freeze({
    params: wgslResource({
        name: 'position_step',
        binding: { uniform: true },
        type: { schema: PositionStepParamsSchema },
        frequency: 'draw',
        // Uma região por iteração do uniforme por região do Resource de trabalho (offset dinâmico, spec 039).
        provider: { slot: 'work', descriptor: POSITION_STEP_PARAMS },
    }),
    particles: wgslResource({
        name: 'particles',
        binding: { storage: 'read_write' },
        type: { schema: XPBDSoftSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'bodies' },
    }),
    live: wgslResource({
        name: 'live',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'bodies', part: 'live' },
    }),
});

const R = positionStepResources;

/** Predição (gravidade e campos + integração explícita; a partícula fixa copia `pos` para `pred`). */
/**
 * Os alvos e as posições no corpo dos corpos cinemáticos (spec 045, T049; os pools da cena, `KinematicTarget` e
 * `KinematicLocal`), com o registro do corpo.
 */
const positionKinematic = wgslModule({
    name: 'position_kinematic',
    source: '',
    requires: [
        bodyRecord,
        quat,
        wgslResource({
            name: 'kinematic_targets',
            binding: { storage: 'read' },
            type: { schema: KinematicTargetSchema, array: true },
            frequency: 'stage',
            provider: { pool: KinematicTargetSchema.name },
        }),
        wgslResource({
            name: 'kinematic_locals',
            binding: { storage: 'read' },
            type: { schema: KinematicLocalSchema, array: true },
            frequency: 'stage',
            provider: { pool: KinematicLocalSchema.name },
        }),
    ],
    structs: [KinematicTargetSchema, KinematicLocalSchema],
});

export const positionPredict = wgslModule({
    name: 'position_predict',
    source: positionPredictSource,
    requires: [
        bodySleeping,
        positionKinematic,
        positionBlock,
        poolLive,
        fieldPointTypes,
        fieldAccelReady,
        stepClock,
        WORKGROUP_SIZE.module,
        R.params,
        R.particles,
        R.live,
    ],
    structs: [PositionStepParamsSchema],
});

/** Colisão da posição prevista com os colliders (spec 010; só com colliders na cena). */
export const positionCollide = wgslModule({
    name: 'position_collide',
    source: positionCollideSource,
    requires: [
        bodySleeping,
        poolLive,
        contactReaction,
        bodyMaterial,
        stepClock,
        WORKGROUP_SIZE.module,
        R.params,
        R.particles,
        R.live,
    ],
    structs: [PositionStepParamsSchema],
});

/** Velocidade a partir de `pred − pos`, com o amortecimento do material do corpo, e avanço de `pos`. */
export const positionVelocity = wgslModule({
    name: 'position_velocity',
    source: positionVelocitySource,
    requires: [
        bodySleeping,
        poolLive,
        stepClock,
        bodyMaterial,
        WORKGROUP_SIZE.module,
        R.params,
        R.particles,
        R.live,
    ],
    structs: [PositionStepParamsSchema],
});

/** O pipeline da predição, declarado igual pelo XPBD e pelo FEM. */
export const POSITION_PREDICT: PipelineDescriptor = {
    id: 'position_predict',
    role: 'compute',
    shader: positionPredict,
    entryPoints: ['position_predict_main'],
};

/** O pipeline da colisão, declarado igual pelo XPBD e pelo FEM. */
export const POSITION_COLLIDE: PipelineDescriptor = {
    id: 'position_collide',
    role: 'compute',
    shader: positionCollide,
    entryPoints: ['position_collide_main'],
};

/** O pipeline da velocidade, declarado igual pelo XPBD e pelo FEM. */
export const POSITION_VELOCITY: PipelineDescriptor = {
    id: 'position_velocity',
    role: 'compute',
    shader: positionVelocity,
    entryPoints: ['position_velocity_main'],
};

/**
 * Os parâmetros do autocontato dos corpos moles (spec 046, T075; `soft_self_contact.wgsl`), escritos por evento: os
 * triângulos do pool, a espessura (um quarto da menor aresta de repouso dos triângulos, até o dobro do raio de contato),
 * o lado da célula da grade (os triângulos vizinhos de um ponto ficam nas 27 células em volta) e a máscara da tabela.
 */
export const SoftSelfParamsSchema = new StructSchema(
    'SoftSelfParams',
    {
        faces: FieldType.u32,
        table_mask: FieldType.u32,
        cell: FieldType.f32,
        thickness: FieldType.f32,
    },
    { addressSpace: 'uniform' },
);

const softPrivate = (
    name: string,
    access: 'read' | 'read_write',
    type: Parameters<typeof wgslResource>[0]['type'],
) =>
    wgslResource({
        name,
        binding: { storage: access },
        type: type!,
        frequency: 'stage',
        provider: 'private',
    });

/**
 * Os recursos do autocontato: os triângulos (o pool do slot `faces` do estágio, no layout de `XPBDFace` — o `FEMFace`
 * é igual), os parâmetros, os centros dos triângulos para a grade, a grade e as somas das correções.
 */
export const softSelfResources = Object.freeze({
    faces: wgslResource({
        name: 'soft_faces',
        binding: { storage: 'read' },
        type: { schema: XPBDFaceSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'faces' },
    }),
    params: wgslResource({
        name: 'soft_self',
        binding: { uniform: true },
        type: { schema: SoftSelfParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    items: softPrivate('soft_face_items', 'read_write', { wgsl: 'vec4f', array: true }),
    cellStart: softPrivate('soft_cell_start', 'read', { wgsl: 'u32', array: true }),
    cellCount: softPrivate('soft_cell_count', 'read', { wgsl: 'u32', array: true }),
    cellItems: softPrivate('soft_cell_items', 'read', { wgsl: 'u32', array: true }),
    delta: softPrivate('soft_self_delta', 'read_write', { wgsl: 'atomic<i32>', array: true }),
});

/** Os programas do autocontato. */
export const softSelfContact = wgslModule({
    name: 'soft_self_contact',
    source: softSelfContactSource,
    requires: [
        poolLive,
        spatialHash,
        bodyMaterial,
        triangleClosest,
        WORKGROUP_SIZE.module,
        R.params,
        R.particles,
        R.live,
        softSelfResources.faces,
        softSelfResources.params,
        softSelfResources.items,
        softSelfResources.cellStart,
        softSelfResources.cellCount,
        softSelfResources.cellItems,
        softSelfResources.delta,
    ],
    structs: [PositionStepParamsSchema, SoftSelfParamsSchema, XPBDFaceSchema],
});

const softSelf = (entry: string): PipelineDescriptor => ({
    id: `soft_self_${entry}`,
    role: 'compute',
    shader: softSelfContact,
    entryPoints: [`soft_self_${entry}_main`],
});

/** Os pipelines do autocontato (os centros, vértice contra triângulo, aresta contra aresta, a aplicação). */
export const SOFT_SELF_ITEMS = softSelf('items');
export const SOFT_SELF_VERTEX = softSelf('vertex');
export const SOFT_SELF_EDGE = softSelf('edge');
export const SOFT_SELF_APPLY = softSelf('apply');

/** As somas do momento e da massa por registro de corpo (C23): quatro inteiros por registro, em ponto fixo. */
export const softMomentumResources = Object.freeze({
    momentum: softPrivate('soft_body_momentum', 'read_write', { wgsl: 'atomic<i32>', array: true }),
});

/** A velocidade do centro de massa de cada corpo mole, gravada nas partículas (C23; `soft_body_momentum.wgsl`). */
export const softBodyMomentum = wgslModule({
    name: 'soft_momentum',
    source: softBodyMomentumSource,
    requires: [
        poolLive,
        WORKGROUP_SIZE.module,
        R.params,
        R.particles,
        R.live,
        softMomentumResources.momentum,
    ],
    structs: [PositionStepParamsSchema],
});

const softMomentum = (entry: string): PipelineDescriptor => ({
    id: `soft_momentum_${entry}`,
    role: 'compute',
    shader: softBodyMomentum,
    entryPoints: [`soft_momentum_${entry}_main`],
});

/** Os pipelines da velocidade do centro de massa (zerar por registro, somar e espalhar por partícula). */
export const SOFT_MOMENTUM_CLEAR = softMomentum('clear');
export const SOFT_MOMENTUM_SUM = softMomentum('sum');
export const SOFT_MOMENTUM_SPREAD = softMomentum('spread');
