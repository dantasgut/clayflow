import { wgslModule } from '../../../scene/shaders/WgslModule';
import { POINT_PARAMS, wgslPoint } from '../../../scene/shaders/WgslPoint';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import {
    camera,
    constants,
    sampling,
    finite,
    linalg,
    mat,
    quat,
    xformAffine,
    xformProjective,
    viewSpace,
    xformTrs,
    positionBlock,
    wideInt,
    shadowVirtual,
} from '../../gpu/shaders/math';
import {
    activeCameraResource,
    cameraAbsoluteWriteResource,
    frameReferenceWriteResource,
    cameraMatricesWriteResource,
    cameraParamsResource,
    camerasResource,
    timeResource,
    lightsResource,
    lightSourcesResource,
    shadowMapsResource,
    transformsResource,
    worldInversesWriteResource,
    worldsResource,
    worldsWriteResource,
} from '../resources';
import transformComposeSource from '../../gpu/wgsl/kernels/transform_compose.wgsl?raw';
import transformLinkSource from '../../gpu/wgsl/kernels/transform_link.wgsl?raw';
import transformLocalSource from '../../gpu/wgsl/kernels/transform_local.wgsl?raw';
import transformFnReadySource from '../../gpu/wgsl/kernels/transform_fn_ready.wgsl?raw';
import transformComposeFnSource from '../../gpu/wgsl/kernels/transform_compose_fn.wgsl?raw';
import transformInverseSource from '../../gpu/wgsl/kernels/transform_inverse.wgsl?raw';
import cameraSpaceSource from '../../gpu/wgsl/math/camera_space.wgsl?raw';
import cameraComposeSource from '../../gpu/wgsl/kernels/camera_compose.wgsl?raw';
import cameraPointTypesSource from '../../gpu/wgsl/kernels/camera_point_types.wgsl?raw';
import cameraFnReadySource from '../../gpu/wgsl/kernels/camera_fn_ready.wgsl?raw';
import cameraComposeFnSource from '../../gpu/wgsl/kernels/camera_compose_fn.wgsl?raw';
import cameraAbsoluteSource from '../../gpu/wgsl/kernels/camera_absolute.wgsl?raw';
import shadowMatrixSource from '../../gpu/wgsl/kernels/shadow_matrix.wgsl?raw';
import shadowMatrixEyeSource from '../../gpu/wgsl/kernels/shadow_matrix_eye.wgsl?raw';
import shadowMatrixOriginSource from '../../gpu/wgsl/kernels/shadow_matrix_origin.wgsl?raw';
import { Camera } from '../Camera';
import { Light } from '../Light';
import { LightViewAtlas } from '../LightViewAtlas';
import { ShadowMap } from '../ShadowMap';
import {
    CameraComposeParamsSchema,
    CameraFnEntrySchema,
    CameraFnGroupSchema,
    CameraInstanceSchema,
    CameraRecordSchema,
} from './CameraSchemas';
import {
    ShadowMatrixInstanceSchema,
    ShadowMatrixParamsSchema,
    ShadowRecordSchema,
} from './ShadowMatrixSchemas';
import { Transform } from '../../scene/Transform';
import {
    TransformFnGroupSchema,
    TransformFnPairSchema,
    TransformLevelSchema,
    TransformLinkSchema,
    TransformParamsSchema,
} from './TransformParams';

// Recursos dos estágios de transformação, câmera e matriz de sombra (spec 031): parâmetros do estágio e listas em
// `stage`; regiões por grupo ou nível (offset dinâmico) em `draw` — descritores do Resource de trabalho de cada estágio
// (spec 039, fornecedor `{ slot: 'work', descriptor }`). Registros e listas mantidos pela C2 vêm do pool.

const stageUniform = (
    name: string,
    type: WgslResourceType,
    descriptor: string,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { uniform: true },
        type,
        frequency: 'stage',
        provider: { slot: 'work', descriptor },
    });
const stepUniform = (
    name: string,
    type: WgslResourceType,
    descriptor: string,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { uniform: true },
        type,
        frequency: 'draw',
        provider: { slot: 'work', descriptor },
    });
const poolRead = (name: string, type: WgslResourceType & { readonly schema: { name: string } }) =>
    wgslResource({
        name,
        binding: { storage: 'read' },
        type,
        frequency: 'stage',
        provider: { pool: type.schema.name },
    });

/** Recursos do estágio de transformação. */
export const transformResources = Object.freeze({
    params: stageUniform('params', { schema: TransformParamsSchema }, 'transform_params'),
    links: wgslResource({
        name: 'links',
        binding: { storage: 'read' },
        type: { schema: TransformLinkSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'work', descriptor: 'transform_links' },
    }),
    level: stepUniform('level', { schema: TransformLevelSchema }, 'transform_level'),
    fnPairs: wgslResource({
        name: 'transform_fn_pairs',
        binding: { storage: 'read' },
        type: { schema: TransformFnPairSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'work', descriptor: 'transform_fn_pairs' },
    }),
    fnGroup: stepUniform(
        'transform_fn_group',
        { schema: TransformFnGroupSchema },
        'transform_fn_group',
    ),
});

/** Recursos do estágio de câmera. */
export const cameraResources = Object.freeze({
    compose: stageUniform('compose', { schema: CameraComposeParamsSchema }, 'camera_compose'),
    records: poolRead('camera_records', { schema: CameraRecordSchema, array: true }),
    list: poolRead('camera_list', { schema: CameraInstanceSchema, array: true }),
    fnList: wgslResource({
        name: 'camera_fn_list',
        binding: { storage: 'read' },
        type: { schema: CameraFnEntrySchema, array: true },
        frequency: 'stage',
        provider: { slot: 'work', descriptor: 'camera_fn_list' },
    }),
    fnGroup: stepUniform('camera_fn_group', { schema: CameraFnGroupSchema }, 'camera_fn_group'),
});

/** Recursos do estágio da matriz de sombra. */
export const shadowMatrixResources = Object.freeze({
    params: stageUniform(
        'shadow_params',
        { schema: ShadowMatrixParamsSchema },
        'shadow_matrix_params',
    ),
    records: poolRead('shadow_records', { schema: ShadowRecordSchema, array: true }),
    list: poolRead('shadow_list', { schema: ShadowMatrixInstanceSchema, array: true }),
    /** O referencial do quadro (a fatia de agora da série `ShadowMatrix`), escrito. */
    current: wgslResource({
        name: 'shadow_matrices',
        binding: { storage: 'read_write' },
        type: { schema: ShadowMap.matrixSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'matrices', lag: 0 },
    }),
    /** O referencial do quadro anterior (atraso 1). */
    previous: wgslResource({
        name: 'shadow_matrices_previous',
        binding: { storage: 'read' },
        type: { schema: ShadowMap.matrixSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'matrices', lag: 1 },
    }),
    /** As matrizes das câmeras (a posição da ativa). */
    cameras: poolRead('shadow_cameras', { schema: Camera.matricesSchema, array: true }),
    /** As faixas e o reservatório do atlas único (spec 013): a base da vista de cada mapa. */
    atlas: wgslResource({
        name: 'light_view_atlas_params',
        binding: { uniform: true },
        type: { schema: LightViewAtlas.schema },
        frequency: 'stage',
        provider: { slot: 'atlas', descriptor: 'params' },
    }),
});

/** Matriz local `M = T · R · S` e matriz de normais de um `Transform` (raízes e níveis da hierarquia). */
export const transformLocal = wgslModule({
    name: 'transform_local',
    source: transformLocalSource,
    requires: [quat, mat, xformTrs, positionBlock],
    structs: [Transform.schema, Transform.worldSchema],
});

/** Composição `M = T · R · S` e matriz de normais de cada `Transform` (estágio de transformação). */
export const transformCompose = wgslModule({
    name: 'transform_compose',
    source: transformComposeSource,
    requires: [
        transformLocal,
        WORKGROUP_SIZE.module,
        transformsResource,
        worldsWriteResource,
        transformResources.params,
    ],
    structs: [Transform.schema, Transform.worldSchema, TransformParamsSchema],
});

/** Inversa afim de cada matriz de mundo, no pool `WorldInverse` (spec 037; só com o pool pedido). */
export const transformInverse = wgslModule({
    name: 'transform_inverse',
    source: transformInverseSource,
    requires: [
        xformAffine,
        WORKGROUP_SIZE.module,
        worldsResource,
        worldInversesWriteResource,
        transformResources.params,
    ],
    structs: [Transform.worldSchema, Transform.worldInverseSchema, TransformParamsSchema],
});

/**
 * Espaços pela câmera (spec 037, R4): `camera_ray(slot, px, size)` (o raio de um pixel), `motion_vector(anterior,
 * atual, slot)` e `pixel_footprint(slot, size, ponto)`, das matrizes guardadas da câmera.
 */
export const cameraSpace = wgslModule({
    name: 'camera_space',
    source: cameraSpaceSource,
    requires: [camerasResource, viewSpace, positionBlock],
});

/** Um nível da hierarquia: `world = world[pai] · M` para cada elo do nível (spec 007). */
export const transformLink = wgslModule({
    name: 'transform_link',
    source: transformLinkSource,
    requires: [
        transformLocal,
        WORKGROUP_SIZE.module,
        transformsResource,
        worldsWriteResource,
        transformResources.links,
        transformResources.level,
    ],
    structs: [Transform.schema, Transform.worldSchema, TransformLinkSchema, TransformLevelSchema],
});

/** Função pronta do ponto `transform` (spec 009): o TRS. Uma `TransformFunction` toma o lugar deste módulo. */
export const transformFnReady = wgslModule({
    name: 'transform_fn_ready',
    source: transformFnReadySource,
    requires: [transformLocal],
    structs: [Transform.schema, Transform.worldSchema],
});

/** Composição de um grupo de entidades pela função `transform` delas (spec 009). */
export const transformComposeFn = wgslModule({
    name: 'transform_compose_fn',
    source: transformComposeFnSource,
    // `transform_local` (e quat, mat, linalg) ficam à mão das funções do usuário, que substituem só o pronto.
    requires: [
        transformLocal,
        linalg,
        finite,
        transformFnReady,
        WORKGROUP_SIZE.module,
        transformsResource,
        worldsWriteResource,
        transformResources.fnPairs,
        transformResources.fnGroup,
        timeResource,
    ],
    structs: [
        Transform.schema,
        Transform.worldSchema,
        TransformFnPairSchema,
        TransformFnGroupSchema,
    ],
});

/**
 * Ponto `transform` (spec 009): `fn transform_fn(slot: u32, t: Transform, data: TransformFnParams, time: f32) ->
 * mat4x4f` — a matriz local da entidade (o `Parent` compõe sobre ela). Pronta: TRS. Disponíveis para a função:
 * `transform_local` (TRS), `quat`, `mat` e `linalg` da `wgslLib`.
 */
export const transformPoint = wgslPoint({
    name: 'transform',
    required: {
        name: 'transform_fn',
        params: ['u32', 'Transform', POINT_PARAMS, 'f32'],
        returns: 'mat4x4f',
        names: ['slot', 't', 'data', 'time'],
    },
    paramsAlias: 'TransformFnParams',
    ready: transformFnReady,
    hosts: () => [transformComposeFn],
});

/** As matrizes da câmera no referencial absoluto em f32 (spec 044), depois das do referencial dela. */
const cameraAbsolute = wgslModule({
    name: 'camera_absolute',
    source: cameraAbsoluteSource,
    requires: [positionBlock, cameraMatricesWriteResource, cameraAbsoluteWriteResource],
    structs: [Camera.matricesSchema, Camera.absoluteSchema],
});

/** Matrizes de cada câmera viva a partir dos parâmetros e da matriz de mundo do seu `Transform` (spec 007). */
export const cameraCompose = wgslModule({
    name: 'camera_compose',
    source: cameraComposeSource,
    requires: [
        frameReferenceWriteResource,
        activeCameraResource,
        cameraAbsolute,
        camera,
        sampling,
        xformProjective,
        positionBlock,
        WORKGROUP_SIZE.module,
        cameraParamsResource,
        cameraMatricesWriteResource,
        worldsResource,
        cameraResources.records,
        cameraResources.list,
        cameraResources.compose,
    ],
    structs: [
        Camera.frameReferenceSchema,
        Camera.schema,
        Camera.matricesSchema,
        Transform.worldSchema,
        CameraRecordSchema,
        CameraInstanceSchema,
        CameraComposeParamsSchema,
    ],
});

/** Tipos do ponto `camera` (spec 009): `CameraOut { view, projection }`. */
export const cameraPointTypes = wgslModule({
    name: 'camera_point_types',
    source: cameraPointTypesSource,
});

/** Função pronta do ponto `camera` (spec 009): vista rígida e perspectiva/ortográfica. */
export const cameraFnReady = wgslModule({
    name: 'camera_fn_ready',
    source: cameraFnReadySource,
    requires: [cameraPointTypes, camera],
    structs: [Camera.schema],
});

/** Câmeras de um grupo de função `camera` (spec 009), depois da composição padrão. */
export const cameraComposeFn = wgslModule({
    name: 'camera_compose_fn',
    source: cameraComposeFnSource,
    // `camera` (perspectiva, ortográfica, vista, lookAt) e os tipos ficam à mão da função do usuário.
    requires: [
        cameraAbsolute,
        cameraPointTypes,
        camera,
        xformAffine,
        xformProjective,
        finite,
        cameraFnReady,
        WORKGROUP_SIZE.module,
        cameraParamsResource,
        cameraMatricesWriteResource,
        worldsResource,
        cameraResources.fnList,
        cameraResources.fnGroup,
        timeResource,
    ],
    structs: [
        Camera.schema,
        Camera.matricesSchema,
        Transform.worldSchema,
        CameraFnEntrySchema,
        CameraFnGroupSchema,
    ],
});

/**
 * Ponto `camera` (spec 009): `fn camera_fn(c: Camera, world: mat4x4f, aspect: f32, data: CameraFnParams, time: f32)
 * -> CameraOut` (vista e projeção) e, opcional, `fn camera_project(view_pos: vec3f, data: CameraFnParams) -> vec4f`
 * — a projeção de um ponto da vista para o clip, para projeções que não cabem numa matriz (aplicada por vértice no
 * desenho). Pronta: perspectiva/ortográfica e vista rígida. Disponíveis para a função: `camera_perspective`,
 * `camera_orthographic`, `camera_view`, `camera_look_at`, `mat`, `quat`, `linalg`.
 */
export const cameraPoint = wgslPoint({
    name: 'camera',
    required: {
        name: 'camera_fn',
        params: ['Camera', 'mat4x4f', 'f32', POINT_PARAMS, 'f32'],
        returns: 'CameraOut',
        names: ['c', 'world', 'aspect', 'data', 'time'],
    },
    optional: [{ name: 'camera_project', params: ['vec3f', POINT_PARAMS], returns: 'vec4f' }],
    paramsAlias: 'CameraFnParams',
    ready: cameraFnReady,
    hosts: () => [cameraComposeFn],
});

/** O referencial do mapa de sombra virtual de cada luz direcional que projeta sombra (spec 007; spec 034, T060). */
const shadowMatrixCommon = wgslModule({
    name: 'shadow_matrix',
    source: shadowMatrixSource,
    requires: [
        shadowVirtual,
        WORKGROUP_SIZE.module,
        constants,
        sampling,
        timeResource,
        lightsResource,
        lightSourcesResource,
        positionBlock,
        wideInt,
        shadowMapsResource,
        shadowMatrixResources.current,
        shadowMatrixResources.previous,
        shadowMatrixResources.records,
        shadowMatrixResources.list,
        shadowMatrixResources.params,
        shadowMatrixResources.atlas,
    ],
    structs: [
        Light.schema,
        Light.frameSchema,
        ShadowMap.schema,
        ShadowMap.matrixSchema,
        LightViewAtlas.schema,
        ShadowRecordSchema,
        ShadowMatrixInstanceSchema,
        ShadowMatrixParamsSchema,
    ],
});

/**
 * As entradas do referencial: com a câmera ativa (`camera`, pelo pool das matrizes) e sem câmera (`origin`, os níveis em
 * volta da origem).
 */
export const shadowMatrix = {
    camera: wgslModule({
        name: 'shadow_matrix_eye',
        source: shadowMatrixEyeSource,
        requires: [
            NONE.module,
            activeCameraResource,
            cameraParamsResource,
            shadowMatrixCommon,
            shadowMatrixResources.cameras,
        ],
        structs: [Camera.matricesSchema],
    }),
    origin: wgslModule({
        name: 'shadow_matrix_origin',
        source: shadowMatrixOriginSource,
        requires: [shadowMatrixCommon],
    }),
} as const;
