import { mediumLight } from '../../scene/lightSource/shaders';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { slot } from '../../../scene/flows/slots';
import { pagedSeriesArena } from '../../../scene/shaders/poolArena';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { fieldStruct } from '../../../scene/descriptors/StructSchema';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';
import refractionQueueSource from '../../gpu/wgsl/refraction/refraction_queue.wgsl?raw';
import refractionInterfaceSource from '../../gpu/wgsl/refraction/refraction_interface.wgsl?raw';
import refractionMediaSource from '../../gpu/wgsl/refraction/refraction_media.wgsl?raw';
import refractionCameraSource from '../../gpu/wgsl/refraction/refraction_camera.wgsl?raw';
import refractionPathSource from '../../gpu/wgsl/refraction/refraction_path.wgsl?raw';
import refractionSceneSource from '../../gpu/wgsl/refraction/refraction_scene.wgsl?raw';
import refractionVolumeRequestSource from '../../gpu/wgsl/refraction/refraction_volume_request.wgsl?raw';
import refractionVolumeMeshSource from '../../gpu/wgsl/refraction/refraction_volume_mesh.wgsl?raw';
import refractionEndsSource from '../../gpu/wgsl/refraction/refraction_ends.wgsl?raw';
import refractionBlockSource from '../../gpu/wgsl/refraction/refraction_block.wgsl?raw';
import { transmissionResources } from '../../material/shaders';
import refractionChainSource from '../../gpu/wgsl/refraction/refraction_chain.wgsl?raw';
import refractionSheetSource from '../../gpu/wgsl/refraction/refraction_sheet.wgsl?raw';
import refractionBlockRecordsSource from '../../gpu/wgsl/refraction/refraction_block_records.wgsl?raw';
import refractionChainArgsSource from '../../gpu/wgsl/refraction/refraction_chain_args.wgsl?raw';
import refractionGradientSource from '../../gpu/wgsl/refraction/refraction_gradient.wgsl?raw';
import refractionMeasureSource from '../../gpu/wgsl/refraction/refraction_measure.wgsl?raw';
import refractionHistorySource from '../../gpu/wgsl/refraction/refraction_history.wgsl?raw';
import refractionDenoiseSourceSource from '../../gpu/wgsl/refraction/refraction_denoise_source.wgsl?raw';
import refractionCompositeSource from '../../gpu/wgsl/refraction/refraction_composite.wgsl?raw';
import refractionCompositeDenoisedSource from '../../gpu/wgsl/refraction/refraction_composite_denoised.wgsl?raw';
import refractionScreenSource from '../../gpu/wgsl/refraction/refraction_screen.wgsl?raw';
import refractionMotionSource from '../../gpu/wgsl/refraction/refraction_motion.wgsl?raw';
import refractionReflectionSource from '../../gpu/wgsl/refraction/refraction_reflection.wgsl?raw';
import {
    basis,
    bsdf,
    camera,
    color,
    constants,
    random,
    viewSpace,
    xformAffine,
    octahedral,
    mediumPhase,
    positionBlock,
} from '../../gpu/shaders/math';
import { temporalFilterResources } from '../temporal/shaders';
import { lightStateRead } from '../../scene/lightState/shaders';
import { closure, closureEval } from '../../material/pbr/shaders';
import { rayDirect, rayHit, rayScene } from '../../raytrace/shaders';
import { rayWave } from '../../raytrace/wave/shaders';
import { fieldResources } from '../../fields/shaders';
import {
    RefractionBlockSchema,
    RefractionMediumSchema,
    RefractionChainSchema,
    RefractionSheetSchema,
    RefractionSplitSchema,
    RefractionStackSchema,
    REFRACTION_MEASURE_WINDOW,
    RefractionDecisionSchema,
    RefractionMeasureParamsSchema,
} from './schemas';
import {
    rayMediaTransmittanceReady,
    rayVolumeBeginReady,
    rayVolumeHitReady,
    rayMediaScatterReady,
    rayVolumeMaterial,
    rayVolumeSurfaceReady,
    rayVolumeTypes,
} from '../../raytrace/points';
import { cameraSpace } from '../../scene/flows/shaders';
import {
    sceneAmbientLightingReady,
    sceneEnvironmentReady,
    sceneIndirectLightingReady,
} from '../../scene/points/lighting';
import {
    sceneAmbientReady,
    sceneFogReady,
    sceneWetnessMovingReady,
    sceneWetnessSlopeReady,
} from '../../scene/points/media';
import {
    activeCameraResource,
    camerasResource,
    timeResource,
    previousWorldsResource,
    renderablesResource,
    worldInversesResource,
    worldsResource,
} from '../../scene/resources';
import { RenderableSchema } from '../../scene/Renderable';
import {
    Refraction,
    REFRACTION_ALBEDO_FORMAT,
    REFRACTION_FRAME_CAMERA,
    REFRACTION_FRAME_COUNT,
    REFRACTION_HIT_FORMAT,
    REFRACTION_TRACE_FORMAT,
    REFRACTION_GRADIENT_FORMAT,
    REFRACTION_MAX_MEDIA,
    REFRACTION_QUEUE_FORMAT,
    REFRACTION_RADIANCE_FORMAT,
    REFRACTION_REQUEST_BACK_FACE,
    REFRACTION_REQUEST_REFLECT,
    REFRACTION_REQUEST_SHEET,
    REFRACTION_REQUEST_VALID,
} from './Refraction';

// Módulos da refração traçada (spec 034, R1): o uniform do `Refraction` (resolver `Refraction.params`), os alvos dele
// ligados pelo `RefractionFlow` (privados do estágio) e os kernels da fila, dos meios da câmera e do traçado.

/** Parâmetros da refração (resolver `Refraction.params`). */
export const refractionParamsResource = wgslResource({
    name: 'refraction',
    binding: { uniform: true },
    type: { schema: Refraction.schema },
    frequency: 'frame',
    provider: { consumer: 'Refraction.params' },
});

const texture = (
    name: string,
    sample: 'u32' | 'f32' | 'depth' = 'u32',
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { texture: { sample } },
        frequency: 'frame',
        provider: 'private',
    });

const storageTexture = (name: string, format: GPUTextureFormat): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storageTexture: { format, access: 'write' } },
        frequency: 'frame',
        provider: 'private',
    });

/**
 * Os canais temporais do sinal da refração (spec 037; spec 042, T047): a radiância, o albedo e a fração com ruído de
 * cada pixel — a fatia de agora (escrita pelo traçado, lida pelo filtro e pela composição) e a do quadro anterior.
 */
export const refractionSignalSlots = Object.freeze({
    refractionRadiance: slot.channel(Refraction.schema, 'radiance', { optional: true }),
    refractionAlbedo: slot.channel(Refraction.schema, 'albedo', { optional: true }),
    refractionNoise: slot.channel(Refraction.schema, 'noise', { optional: true }),
});

/**
 * O canal temporal do estado do quadro (spec 037; constituição VII): a pilha de meios da câmera — a fatia do quadro
 * (escrita no começo do traçado e lida por ele) e a anterior (lida pelo pedido do volume, gravado antes do traçado).
 */
export const refractionFrameSlot = Object.freeze({
    refractionFrame: slot.channel(Refraction.schema, 'frame', { optional: true }),
});

const frameSeries = (
    name: string,
    lag: 0 | 1,
    format?: GPUTextureFormat,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding:
            format === undefined
                ? { texture: { sample: 'u32' } }
                : { storageTexture: { format, access: 'write' } },
        frequency: 'frame',
        provider: { slot: 'refractionFrame', lag },
    });

/** Uma fatia do sinal da refração pelo canal `slotName`: escrita (`format`), ou lida com o atraso `lag`. */
const signalSeries = (
    name: string,
    slotName: keyof typeof refractionSignalSlots,
    lag: 0 | 1,
    format?: GPUTextureFormat,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding:
            format === undefined
                ? { texture: { sample: 'f32' } }
                : { storageTexture: { format, access: 'write' } },
        // Noutro grupo que os canais do estágio (o ponto mostrado, os do filtro): as fases dos anéis se multiplicam
        // por grupo.
        frequency: 'frame',
        provider: { slot: slotName, lag },
    });

/** O canal temporal do ponto mostrado (spec 037): a fatia de agora e a do quadro anterior. */
export const refractionHitSlots = Object.freeze({
    refractionHit: slot.channel(Refraction.schema, 'hit', { optional: true }),
});

/** O ponto do último traçado de cada pixel, série temporal (spec 037): o estágio da refração o escreve e o lê. */
export const refractionTraceSlots = Object.freeze({
    refractionTrace: slot.channel(Refraction.schema, 'trace', { optional: true }),
});

/** A fatia do ponto mostrado com atraso `lag` (0 agora, 1 o quadro anterior), lida ou (`write`) escrita. */
const hitSeries = (name: string, lag: 0 | 1, write = false): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: write
            ? { storageTexture: { format: REFRACTION_HIT_FORMAT, access: 'write' } }
            : { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: { slot: 'refractionHit', lag },
    });

/** A fatia do último traçado com atraso `lag` (0 agora, escrita; 1 o quadro anterior, lida). */
const traceSeries = (name: string, lag: 0 | 1): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding:
            lag === 0
                ? { storageTexture: { format: REFRACTION_TRACE_FORMAT, access: 'write' } }
                : { texture: { sample: 'u32' } },
        frequency: 'stage',
        provider: { slot: 'refractionTrace', lag },
    });

const priv = (name: string, access: 'read' | 'read_write', type: WgslResourceType): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

/**
 * Recursos privados do estágio: o pedido por pixel, a fila (escrita na compactação, lida no traçado) e a contagem dela,
 * o estado do quadro (os meios da câmera e a contagem; escrito e lido), a radiância traçada, o ponto que o pixel mostra
 * e o gradiente temporal com os raios dele; e, de quem os lê, os mesmos como textura e a profundidade do pedido.
 */
export const refractionResources = Object.freeze({
    request: texture('refraction_request'),
    queueOut: storageTexture('refraction_queue_out', REFRACTION_QUEUE_FORMAT),
    queueIn: texture('refraction_queue_in'),
    queueCount: wgslResource({
        name: 'refraction_queue_count',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'frame',
        provider: 'private',
    }),
    /** As rodadas ao fim das quais ainda havia caminho vivo (a palavra 0; lida de volta pelo estágio). */
    roundCount: wgslResource({
        name: 'refraction_round_count',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'frame',
        provider: 'private',
    }),
    frameOut: frameSeries('refraction_frame_out', 0, 'rgba32uint'),
    frame: frameSeries('refraction_frame', 0),
    /** O estado do quadro anterior (o pedido do volume, antes do traçado). */
    framePrevious: frameSeries('refraction_frame', 1),
    radianceOut: signalSeries(
        'refraction_radiance_out',
        'refractionRadiance',
        0,
        REFRACTION_RADIANCE_FORMAT,
    ),
    radiance: signalSeries('refraction_radiance', 'refractionRadiance', 0),
    radiancePrevious: signalSeries('refraction_radiance_previous', 'refractionRadiance', 1),
    hitOut: hitSeries('refraction_hit_out', 0, true),
    hit: hitSeries('refraction_hit', 0),
    hitPrevious: hitSeries('refraction_hit_previous', 1),
    /** O ponto do último traçado de cada pixel: a fatia de agora (escrita) e a do quadro anterior. */
    traceOut: traceSeries('refraction_trace_out', 0),
    tracePrevious: traceSeries('refraction_trace_previous', 1),
    albedoOut: signalSeries(
        'refraction_albedo_out',
        'refractionAlbedo',
        0,
        REFRACTION_ALBEDO_FORMAT,
    ),
    albedo: signalSeries('refraction_albedo', 'refractionAlbedo', 0),
    albedoPrevious: signalSeries('refraction_albedo_previous', 'refractionAlbedo', 1),
    noiseOut: signalSeries('refraction_noise_out', 'refractionNoise', 0, 'r32float'),
    noise: signalSeries('refraction_noise', 'refractionNoise', 0),
    noisePrevious: signalSeries('refraction_noise_previous', 'refractionNoise', 1),
    gradientOut: storageTexture('refraction_gradient_out', REFRACTION_GRADIENT_FORMAT),
    gradient: texture('refraction_gradient', 'f32'),
    requestDepth: texture('refraction_request_depth', 'depth'),
    /** O peso do reflexo traçado dos opacos lisos (spec 011, T114), lido pela composição dele. */
    reflectance: texture('refraction_reflectance', 'f32'),
    /** A refração com trabalho fixo por pixel (spec 039 refeita): as vagas de um bloco e o cabeçalho do quadro. */
    paths: priv('refraction_paths', 'read_write', { schema: RefractionChainSchema, array: true }),
    /** A dispersão adiada de cada vaga (o mesmo índice das vagas), à parte do estado lido em cada rodada. */
    splits: priv('refraction_splits', 'read_write', { schema: RefractionSplitSchema, array: true }),
    pathQueue: priv('refraction_path_queue', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    /** Os argumentos do despacho indireto da rodada (grupos x, y, z). */
    pathArgs: priv('refraction_path_args', 'read_write', { wgsl: 'u32', array: true }),
    /** A óptica da água ampla (spec 050): o registro de cada bloco do bloco corrente e o cabeçalho (o primeiro bloco). */
    sheets: priv('refraction_sheets', 'read_write', { schema: RefractionSheetSchema, array: true }),
    sheetHeader: priv('refraction_sheet_header', 'read_write', {
        wgsl: 'atomic<u32>',
        array: true,
    }),
    /** O registro de cada bloco 2×2 traçado no quadro (o representante), para a reconstrução. */
    blocks: pagedSeriesArena({
        name: 'refraction_blocks',
        series: 'refraction_blocks',
        part: 'content',
        element: fieldStruct(RefractionBlockSchema),
    }),
    /** Os carimbos das páginas da série dos blocos (a época em que cada bloco foi escrito). */
    blockPages: pagedSeriesArena({
        name: 'refraction_block_pages',
        series: 'refraction_blocks',
        part: 'stamps',
    }),
    /** O relógio da série dos blocos (`vec4u`: a época). */
    blockClock: wgslResource({
        name: 'refraction_block_clock',
        binding: { uniform: true },
        type: { wgsl: 'vec4u' },
        frequency: 'stage',
        provider: { slot: 'refractionBlocks', part: 'clock' },
    }),
    /**
     * Por pixel: o quadro (+ 1; 0 = nenhum), a distância do pedido e a luminância do último valor exato dele — série por
     * páginas do canal 037 (spec 042, T047; uma página por pixel), pelo slot `refractionStamps`.
     */
    stamps: pagedSeriesArena({
        name: 'refraction_stamps',
        series: 'refraction_stamps',
        part: 'content',
        element: FieldType.vec4u,
    }),
    /** Os carimbos das páginas da série dos carimbos (a época em que cada pixel foi escrito). */
    stampPages: pagedSeriesArena({
        name: 'refraction_stamp_pages',
        series: 'refraction_stamps',
        part: 'stamps',
    }),
    /** O relógio da série dos carimbos (`vec4u`: a época). */
    stampClock: wgslResource({
        name: 'refraction_stamp_clock',
        binding: { uniform: true },
        type: { wgsl: 'vec4u' },
        frequency: 'stage',
        provider: { slot: 'refractionStamps', part: 'clock' },
    }),
    /**
     * Os fins de caminho guardados por pixel, em páginas por ladrilho (`refraction_ends.wgsl`) — série por páginas do
     * canal 037 (spec 042, T047), pelo slot `refractionEnds`.
     */
    ends: wgslResource({
        name: 'refraction_ends',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'stage',
        provider: { slot: 'refractionEnds', lag: 0 },
    }),
    /** Os carimbos das páginas da série dos fins (a época em que cada página foi pedida). */
    endStamps: pagedSeriesArena({
        name: 'refraction_end_stamps',
        series: 'refraction_ends',
        part: 'stamps',
    }),
    /** O relógio da série dos fins (`vec4u`: a época). */
    endClock: wgslResource({
        name: 'refraction_end_clock',
        binding: { uniform: true },
        type: { wgsl: 'vec4u' },
        frequency: 'stage',
        provider: { slot: 'refractionEnds', part: 'clock' },
    }),
});

const R = refractionResources;

/** A meia resolução da refração (spec 039 refeita): o representante de cada bloco 2×2 no quadro. */
const refractionBlock = wgslModule({
    name: 'refraction_block',
    source: refractionBlockSource,
    requires: [
        activeCameraResource,
        REFRACTION_REQUEST_VALID.module,
        refractionParamsResource,
        camerasResource,
        lightStateRead,
        R.request,
    ],
});

/**
 * Os fins de caminho guardados por pixel (spec 011): as páginas por ladrilho, pedidas na fila, e o registro de cada
 * pixel traçado — com as luzes mudando, a luz deles se recalcula sem traçar de novo.
 */
const refractionEnds = wgslModule({
    name: 'refraction_end_pages',
    source: refractionEndsSource,
    requires: [octahedral, timeResource, refractionParamsResource, R.ends, R.endStamps, R.endClock],
});

/** Kernels da fila compacta dos pixels com pedido e da contagem no estado do quadro. */
export const refractionQueue = wgslModule({
    name: 'refraction_queue',
    source: refractionQueueSource,
    requires: [
        WORKGROUP_SIZE.module,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_REFLECT.module,
        REFRACTION_REQUEST_SHEET.module,
        REFRACTION_FRAME_COUNT.module,
        REFRACTION_FRAME_CAMERA.module,
        refractionParamsResource,
        refractionBlock,
        refractionEnds,
        R.request,
        R.queueOut,
        R.queueCount,
        R.frameOut,
        R.framePrevious,
    ],
});

/** Interface dielétrica: Fresnel exato, microfaceta GGX pela distribuição visível, G1, reflexão e refração. */
export const refractionInterface = wgslModule({
    name: 'refraction_interface',
    source: refractionInterfaceSource,
    requires: [bsdf, basis, constants],
});

/** Pilha de meios (prioridade, índice por canal, absorção). */
export const refractionMedia = wgslModule({
    name: 'refraction_media',
    source: refractionMediaSource,
    requires: [NONE.module, closure, REFRACTION_MAX_MEDIA.module],
    structs: [RefractionMediumSchema, RefractionStackSchema],
});

/**
 * O acerto do raio da refração: a malha ou a superfície de um volume (os pontos `ray_volume_hit` e `ray_volume_surface`:
 * a água das partículas, T065e), com o fechamento e a marca de movimento de cada um.
 */
export const refractionScene = wgslModule({
    name: 'refraction_scene',
    source: refractionSceneSource,
    requires: [
        NONE.module,
        rayScene,
        rayHit,
        rayVolumeTypes,
        rayVolumeHitReady,
        rayVolumeSurfaceReady,
        rayVolumeMaterial,
        rayWave,
    ],
});

/** Os meios em que a câmera está, no estado do quadro. */
export const refractionCamera = wgslModule({
    name: 'refraction_camera',
    source: refractionCameraSource,
    requires: [
        activeCameraResource,
        NONE.module,
        REFRACTION_MAX_MEDIA.module,
        REFRACTION_FRAME_CAMERA.module,
        refractionParamsResource,
        refractionMedia,
        refractionScene,
        camerasResource,
        timeResource,
        rayScene,
        rayHit,
        rayWave,
        R.frameOut,
    ],
});

/** Uma amostra do caminho traçado do raio de um pixel (determinística pelo estado aleatório). */
export const refractionPath = wgslModule({
    name: 'refraction_path',
    source: refractionPathSource,
    requires: [
        random,
        mediumPhase,
        mediumLight,
        color,
        NONE.module,
        REFRACTION_MAX_MEDIA.module,
        refractionParamsResource,
        refractionInterface,
        refractionMedia,
        refractionScene,
        rayScene,
        rayHit,
        cameraSpace,
        rayDirect,
        closureEval,
        sceneEnvironmentReady,
        sceneIndirectLightingReady,
        sceneAmbientLightingReady,
        sceneAmbientReady,
        sceneWetnessSlopeReady,
        sceneWetnessMovingReady,
        rayMediaTransmittanceReady,
        rayMediaScatterReady,
        R.frame,
    ],
});

/** O registro de cada bloco 2 × 2 traçado (`refraction_block_records.wgsl`): quem traça o grava, a reconstrução o lê. */
const refractionBlockRecords = wgslModule({
    name: 'refraction_block_records',
    source: refractionBlockRecordsSource,
    requires: [R.blocks, R.blockPages, R.blockClock],
});

/**
 * A óptica da água ampla com orçamento fixo (spec 050; `refraction_sheet.wgsl`): por bloco 2 × 2 cujo pedido é uma
 * folha vista de cima, uma interface, um raio refletido e um refratado, com o espalhamento do meio em forma fechada —
 * fora da fila de caminhos. Nenhuma função `material` (os fechamentos vêm da onda).
 */
export const refractionSheet = wgslModule({
    name: 'refraction_sheet',
    source: refractionSheetSource,
    requires: [
        activeCameraResource,
        WORKGROUP_SIZE.module,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_SHEET.module,
        R.request,
        refractionBlock,
        refractionBlockRecords,
        camerasResource,
        timeResource,
        rayVolumeBeginReady,
        NONE.module,
        REFRACTION_FRAME_COUNT.module,
        refractionParamsResource,
        refractionPath,
        rayWave,
        R.frame,
        R.sheets,
        R.sheetHeader,
    ],
});

/**
 * A refração com trabalho fixo por pixel (spec 039 refeita): as vagas de cada pixel da fila, as rodadas (o acerto de cada
 * vaga na onda e a continuação pelo fechamento avaliado fora) e o fechamento por pixel. Nenhuma função `material`.
 */
export const refractionChain = wgslModule({
    name: 'refraction_chain',
    source: refractionChainSource,
    requires: [
        activeCameraResource,
        WORKGROUP_SIZE.module,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_REFLECT.module,
        REFRACTION_REQUEST_SHEET.module,
        R.request,
        refractionBlock,
        refractionEnds,
        lightStateRead,
        camerasResource,
        timeResource,
        rayVolumeBeginReady,
        NONE.module,
        REFRACTION_FRAME_COUNT.module,
        refractionParamsResource,
        refractionPath,
        rayWave,
        R.queueIn,
        R.frame,
        R.radianceOut,
        R.hitOut,
        R.hitPrevious,
        R.traceOut,
        R.tracePrevious,
        R.albedoOut,
        R.noiseOut,
        R.radiancePrevious,
        R.albedoPrevious,
        R.noisePrevious,
        R.paths,
        R.splits,
        R.pathQueue,
        R.roundCount,
        refractionBlockRecords,
        R.stamps,
        R.stampPages,
        R.stampClock,
    ],
});

/** Os recursos das medidas do traçado (privados do estágio da refração; a série pelo slot `refractionMeasure`). */
export const refractionMeasureResources = Object.freeze({
    params: wgslResource({
        name: 'refraction_measure_params',
        binding: { uniform: true },
        type: { schema: RefractionMeasureParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    queueCount: wgslResource({
        name: 'refraction_queue_count_read',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    roundCount: wgslResource({
        name: 'refraction_round_count_read',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    current: wgslResource({
        name: 'refraction_measure',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'refractionMeasure', lag: 0 },
    }),
    previous: wgslResource({
        name: 'refraction_measure_previous',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'refractionMeasure', lag: 1 },
    }),
    decision: wgslResource({
        name: 'refraction_decision',
        binding: { storage: 'read_write' },
        type: { schema: RefractionDecisionSchema, array: true },
        frequency: 'stage',
        provider: 'private',
    }),
});

/** As medidas do traçado na janela da série e as decisões que saem delas (os blocos, as rodadas, os tamanhos). */
export const refractionMeasure = wgslModule({
    name: 'refraction_measure_kernel',
    source: refractionMeasureSource,
    requires: [
        NONE.module,
        sharedConstant('REFRACTION_MEASURE_WINDOW', REFRACTION_MEASURE_WINDOW, 'u32').module,
        refractionMeasureResources.params,
        refractionMeasureResources.queueCount,
        refractionMeasureResources.roundCount,
        refractionMeasureResources.current,
        refractionMeasureResources.previous,
        refractionMeasureResources.decision,
    ],
});

/** Os argumentos do despacho indireto de cada rodada da cadeia, pelas vagas vivas da lista corrente. */
export const refractionChainArgs = wgslModule({
    name: 'refraction_chain_args',
    source: refractionChainArgsSource,
    requires: [WORKGROUP_SIZE.module, R.pathQueue, R.pathArgs],
});

/**
 * A marca de movimento do quadro anterior por pixel (spec 034, T044a), copiada do alfa do albedo antes do traçado.
 */
export const refractionGradient = wgslModule({
    name: 'refraction_gradient',
    source: refractionGradientSource,
    requires: [
        WORKGROUP_SIZE.module,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_REFLECT.module,
        R.request,
        R.albedo,
        R.gradientOut,
    ],
});

/**
 * O que o histórico de um pixel com pedido precisa: onde estava o ponto mostrado, a largura do pixel nele e a mudança da
 * cena pelo gradiente temporal.
 */
export const refractionHistory = wgslModule({
    name: 'refraction_history',
    source: refractionHistorySource,
    requires: [
        positionBlock,
        worldsResource,
        activeCameraResource,
        xformAffine,
        cameraSpace,
        viewSpace,
        NONE.module,
        refractionParamsResource,
        camerasResource,
        renderablesResource,
        worldInversesResource,
        previousWorldsResource,
        R.hit,
        R.albedo,
        R.gradient,
    ],
    structs: [RenderableSchema],
});

/**
 * A refração como sinal do filtro de sinal traçado (a implementação do ponto `temporal_filter_source`): os pixels com
 * pedido, a radiância e, como guias, o ponto mostrado e o albedo dele.
 */
export const refractionDenoiseSource = wgslModule({
    name: 'refraction_denoise_source',
    source: refractionDenoiseSourceSource,
    requires: [
        activeCameraResource,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_REFLECT.module,
        refractionHistory,
        refractionBlock,
        R.request,
        R.radiance,
        R.hit,
        R.noise,
    ],
});

/** O triângulo de tela cheia dos passes da refração (`refraction_screen_vs`). */
export const refractionScreen = wgslModule({
    name: 'refraction_screen',
    source: refractionScreenSource,
    requires: [viewSpace],
});

/**
 * O pedido pelos volumes (T065f): o triângulo de tela cheia que marca no pedido a superfície de um volume à frente dos
 * opacos, ou todo pixel com a câmera dentro de um — sem e com amostras na profundidade dos opacos.
 */
export const refractionVolumeRequest = {
    single: volumeRequestModule(false),
    multisampled: volumeRequestModule(true),
} as const;

function volumeRequestModule(multisampled: boolean): WgslModule {
    return wgslModule({
        name: multisampled ? 'refraction_volume_request_ms' : 'refraction_volume_request',
        source: refractionVolumeRequestSource,
        requires: [
            activeCameraResource,
            NONE.module,
            REFRACTION_MAX_MEDIA.module,
            R.framePrevious,
            refractionScreen,
            refractionParamsResource,
            camerasResource,
            cameraSpace,
            viewSpace,
            rayVolumeHitReady,
            REFRACTION_REQUEST_VALID.module,
            REFRACTION_REQUEST_BACK_FACE.module,
            multisampled ? transmissionResources.sceneDepthMs : transmissionResources.sceneDepth,
        ],
    });
}

/**
 * O pedido pela malha da superfície dos volumes (spec 039 refeita, D3): os triângulos que o campo extrai, nas duas faces
 * — sem e com amostras na profundidade dos opacos.
 */
export const refractionVolumeMesh = {
    single: volumeMeshModule(false),
    multisampled: volumeMeshModule(true),
} as const;

function volumeMeshModule(multisampled: boolean): WgslModule {
    return wgslModule({
        name: multisampled ? 'refraction_volume_mesh_ms' : 'refraction_volume_mesh',
        source: refractionVolumeMeshSource,
        requires: [
            positionBlock,
            activeCameraResource,
            refractionParamsResource,
            camerasResource,
            REFRACTION_REQUEST_VALID.module,
            REFRACTION_REQUEST_BACK_FACE.module,
            multisampled ? transmissionResources.sceneDepthMs : transmissionResources.sceneDepth,
            fieldResources.mesh,
            fieldResources.params,
        ],
    });
}

/** A composição do traçado nos alvos da cena: a cor e a profundidade dos pixels com pedido. */
export const refractionComposite = wgslModule({
    name: 'refraction_composite',
    source: refractionCompositeSource,
    requires: [
        activeCameraResource,
        refractionScreen,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_REFLECT.module,
        refractionParamsResource,
        cameraSpace,
        sceneFogReady,
        R.request,
        R.radiance,
        R.requestDepth,
    ],
});

/** A composição com a cor do filtro do traçado (com o antisserrilhado temporal). */
export const refractionCompositeDenoised = wgslModule({
    name: 'refraction_composite_denoised',
    source: refractionCompositeDenoisedSource,
    requires: [
        refractionComposite,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_REFLECT.module,
        R.request,
        temporalFilterResources.output,
    ],
});

/**
 * A composição do reflexo traçado dos opacos lisos (spec 011, T114): a radiância do raio refletido pelo peso do lobo,
 * somada à cor da cena nos pixels com pedido de reflexo.
 */
export const refractionReflection = wgslModule({
    name: 'refraction_reflection',
    source: refractionReflectionSource,
    requires: [
        refractionScreen,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_REFLECT.module,
        refractionParamsResource,
        R.request,
        R.radiance,
        R.reflectance,
    ],
});

/**
 * O movimento do que o pixel com pedido mostra (spec 034, T044a): o ponto que o traçado achou, levado do mundo deste
 * quadro ao do anterior pelas matrizes do objeto atingido, e projetado pelas duas câmeras; e se a cena mudou em volta
 * do pixel pelo gradiente temporal (a máscara reativa).
 */
export const refractionMotion = wgslModule({
    name: 'refraction_motion',
    source: refractionMotionSource,
    requires: [
        activeCameraResource,
        cameraSpace,
        refractionScreen,
        REFRACTION_REQUEST_VALID.module,
        REFRACTION_REQUEST_REFLECT.module,
        refractionParamsResource,
        camera,
        camerasResource,
        refractionHistory,
        R.request,
        R.hit,
        R.hitPrevious,
        lightStateRead,
    ],
});
