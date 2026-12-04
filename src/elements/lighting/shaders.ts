import { lightChoose, mediumLight } from '../scene/lightSource/shaders';
import { wgslModule } from '../../scene/shaders/WgslModule';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import giCommonSource from '../gpu/wgsl/gi/gi_common.wgsl?raw';
import giWeightsSource from '../gpu/wgsl/gi/gi_weights.wgsl?raw';
import giSampleSource from '../gpu/wgsl/gi/gi_sample.wgsl?raw';
import giGenerationSource from '../gpu/wgsl/gi/gi_generation.wgsl?raw';
import giDirectSource from '../gpu/wgsl/gi/gi_direct.wgsl?raw';
import giProbeTraceSource from '../gpu/wgsl/gi/gi_probe_trace.wgsl?raw';
import giProbeBlendSource from '../gpu/wgsl/gi/gi_probe_blend.wgsl?raw';
import giProbeClassifySource from '../gpu/wgsl/gi/gi_probe_classify.wgsl?raw';
import giProbeAtlasSource from '../gpu/wgsl/gi/gi_probe_atlas.wgsl?raw';
import giShadeSource from '../gpu/wgsl/gi/gi_shade.wgsl?raw';
import giResponseSource from '../gpu/wgsl/gi/gi_response.wgsl?raw';
import giScreenCommonSource from '../gpu/wgsl/gi/gi_screen_common.wgsl?raw';
import giScreenPlaceSource from '../gpu/wgsl/gi/gi_screen_place.wgsl?raw';
import giScreenTraceSource from '../gpu/wgsl/gi/gi_screen_trace.wgsl?raw';
import giScreenKeptSource from '../gpu/wgsl/gi/gi_screen_kept.wgsl?raw';
import giScreenGuideSource from '../gpu/wgsl/gi/gi_screen_guide.wgsl?raw';
import giScreenAdaptSource from '../gpu/wgsl/gi/gi_screen_adapt.wgsl?raw';
import giWaveScatterSource from '../gpu/wgsl/gi/gi_wave_scatter.wgsl?raw';
import giScreenResolveSource from '../gpu/wgsl/gi/gi_screen_resolve.wgsl?raw';
import giScreenSampleSource from '../gpu/wgsl/gi/gi_screen_sample.wgsl?raw';
import giScreenReprojectSource from '../gpu/wgsl/gi/gi_screen_reproject.wgsl?raw';
import giWaveDirectSource from '../gpu/wgsl/gi/gi_wave_direct.wgsl?raw';
import giWaveThroughSource from '../gpu/wgsl/gi/gi_wave_through.wgsl?raw';
import emittersBuildSource from '../gpu/wgsl/lighting/emitters_build.wgsl?raw';
import emittersLightSource from '../gpu/wgsl/lighting/emitters_light.wgsl?raw';
import giCacheSource from '../gpu/wgsl/gi/gi_cache.wgsl?raw';
import giCacheTraceSource from '../gpu/wgsl/gi/gi_cache_trace.wgsl?raw';
import giCacheKeptSource from '../gpu/wgsl/gi/gi_cache_kept.wgsl?raw';
import { lightStateRead } from '../scene/lightState/shaders';
import giChangeSource from '../gpu/wgsl/gi/gi_change.wgsl?raw';
import giFrameSource from '../gpu/wgsl/gi/gi_frame.wgsl?raw';
import giFrameCameraSource from '../gpu/wgsl/gi/gi_frame_camera.wgsl?raw';
import giFrameOriginSource from '../gpu/wgsl/gi/gi_frame_origin.wgsl?raw';
import { closure, closureEval } from '../material/pbr/shaders';
import { causticsCapable } from './caustics/shaders';
import { rayDirect, rayHit, rayScene } from '../raytrace/shaders';
import { RayWaveEntrySchema, rayWave, rayWaveResources } from '../raytrace/wave/shaders';
import { cameraSpace } from '../scene/flows/shaders';
import { sceneEnvironmentReady } from '../scene/points/lighting';
import { rayVolumeScatterReady, rayVolumeTransmittanceReady } from '../raytrace/points';
import { activeCameraResource, camerasResource, timeResource } from '../scene/resources';
import { sharedConstant } from '../../scene/shaders/SharedConstant';
import {
    GI_CHANGE_FRAMES,
    GI_EMITTER_POINTS,
    GiScreenFilterStepSchema,
    GlobalIlluminationSchema,
    ProbeStateSchema,
} from './schemas';
import { slot } from '../../scene/flows/slots';
import {
    basis,
    color,
    constants,
    random,
    sampling,
    temporal as temporalPieces,
    viewSpace,
    xformRigid,
    octahedral,
    mediumPhase,
} from '../gpu/shaders/math';

// Módulos da iluminação global (spec 033, R2/R5/R6/R7): as sondas (endereçamento, pesos, leitura dos atlas e dos
// rebatimentos), o material e a luz direta nos acertos, os kernels das sondas (raios, acúmulo, estado, atlas) e a leitura
// para o desenho. Os descritores da `GlobalIllumination` vêm dos resolvers `GlobalIllumination.*`; os buffers dos raios
// e dos rebatimentos são privados do `ProbeFlow`.

/**
 * Parâmetros da iluminação global no quadro (resolver `GlobalIllumination.frameParams`): o uniforme montado na GPU pelo
 * estágio das sondas (`gi_frame.wgsl`).
 */
export const giParamsResource = wgslResource({
    name: 'gi',
    binding: { uniform: true },
    type: { schema: GlobalIlluminationSchema },
    frequency: 'frame',
    provider: { consumer: 'GlobalIllumination.frameParams' },
});

/**
 * Os parâmetros montados na GPU (spec 042): o que vem da cena (`GlobalIllumination.params`, enviado quando muda, com a
 * contagem de quadros da série das sondas repassada) e o registro do quadro (escrito pelo kernel).
 */
const giFrameResources = Object.freeze({
    inputs: wgslResource({
        name: 'gi_inputs',
        binding: { uniform: true },
        type: { schema: GlobalIlluminationSchema },
        frequency: 'stage',
        provider: { consumer: 'GlobalIllumination.params' },
    }),
    record: wgslResource({
        name: 'gi_frame',
        binding: { storage: 'read_write' },
        type: { schema: GlobalIlluminationSchema, array: true },
        frequency: 'stage',
        provider: { consumer: 'GlobalIllumination.frame' },
    }),
});

/** O registro do quadro: as cascatas em volta do centro, o rodízio, a rotação dos raios e o tempo. */
const giFrameCommon = wgslModule({
    name: 'gi_frame_common',
    source: giFrameSource,
    requires: [constants, random, giFrameResources.inputs, giFrameResources.record, timeResource],
});

/** As entradas do registro do quadro: com a câmera ativa (`camera`) e sem câmera (`origin`, em volta da origem). */
export const giFrame = {
    camera: wgslModule({
        name: 'gi_frame_camera',
        source: giFrameCameraSource,
        requires: [giFrameCommon, camerasResource, activeCameraResource],
    }),
    origin: wgslModule({
        name: 'gi_frame_origin',
        source: giFrameOriginSource,
        requires: [giFrameCommon],
    }),
} as const;

const probes = (access: 'read' | 'read_write'): WgslResource =>
    wgslResource({
        name: 'gi_probes',
        binding: { storage: access },
        type: { schema: ProbeStateSchema, array: true },
        frequency: 'frame',
        provider: { consumer: 'GlobalIllumination.probes' },
    });

const atlas = (name: string, consumer: string): WgslResource =>
    wgslResource({
        name,
        binding: { texture: { sample: 'f32' } },
        frequency: 'frame',
        provider: { consumer },
    });

const out = (name: string, format: GPUTextureFormat = 'rgba16float'): WgslResource =>
    wgslResource({
        name,
        binding: { storageTexture: { format, access: 'write' } },
        frequency: 'stage',
        provider: 'private',
    });

const priv = (name: string, access: 'read' | 'read_write', type: WgslResourceType): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

/** Recursos da iluminação global. */
export const giResources = Object.freeze({
    params: giParamsResource,
    probes: probes('read'),
    probesWrite: probes('read_write'),
    irradianceAtlas: atlas('gi_irradiance_atlas', 'GlobalIllumination.irradiance'),
    radianceAtlas: atlas('gi_radiance_atlas', 'GlobalIllumination.radiance'),
    visibilityAtlas: atlas('gi_visibility_atlas', 'GlobalIllumination.visibility'),
    sampler: wgslResource({
        name: 'gi_sampler',
        binding: { sampler: 'filtering' },
        frequency: 'frame',
        provider: { consumer: 'GlobalIllumination.sampler' },
    }),
    probeTexture: atlas('gi_probe_texture', 'GlobalIllumination.probeTexture'),
    probeOut: out('gi_probe_out'),
    irradianceOut: out('gi_irradiance_out'),
    radianceOut: out('gi_radiance_out'),
    visibilityOut: out('gi_visibility_out'),
    rays: priv('gi_rays', 'read_write', { wgsl: 'vec4f', array: true }),
    raysRead: priv('gi_rays', 'read', { wgsl: 'vec4f', array: true }),
    generations: priv('gi_generations', 'read_write', { wgsl: 'vec2u', array: true }),
    generationsRead: priv('gi_generations', 'read', { wgsl: 'vec2u', array: true }),
    radianceMap: priv('gi_radiance_map', 'read_write', { wgsl: 'vec2u', array: true }),
    /** A histerese de cada sonda atualizada no quadro (spec 034, T049): o passe da resposta grava, o acúmulo lê. */
    probeHysteresis: priv('gi_probe_hysteresis', 'read_write', { wgsl: 'f32', array: true }),
    radianceMapRead: priv('gi_radiance_map', 'read', { wgsl: 'vec2u', array: true }),
    visibilityMap: priv('gi_visibility_map', 'read_write', { wgsl: 'u32', array: true }),
    visibilityMapRead: priv('gi_visibility_map', 'read', { wgsl: 'u32', array: true }),
    // Coleta final na tela (R2 adendo): as texturas das sondas de tela que o desenho lê, as saídas e o trabalho do
    // quadro (sondas e raios; privados do `ProbeFlow`).
    screenProbe: atlas('gi_screen_probe_texture', 'GlobalIllumination.screenProbe'),
    screenIrradiance: atlas('gi_screen_irradiance_texture', 'GlobalIllumination.screenIrradiance'),
    /** O filtro à-trous das sondas de tela (T054): duas metades de ida e volta, irradiância e variância por sonda. */
    screenFilter: priv('gi_screen_filter', 'read_write', { wgsl: 'vec4f', array: true }),
    /** O passe do filtro: uma região por passe, por offset dinâmico (spec 039). */
    screenFilterStep: wgslResource({
        name: 'gi_screen_filter_step',
        binding: { uniform: true },
        type: { schema: GiScreenFilterStepSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    screenProbeOut: out('gi_screen_probe_out', 'rgba32float'),
    screenIrradianceOut: out('gi_screen_irradiance_out'),
    screenWork: priv('gi_screen_work', 'read_write', { wgsl: 'vec4f', array: true }),
    /** O contador das vagas das sondas de tela extras ocupadas no quadro (spec 034, T058). */
    screenAdaptCount: priv('gi_screen_adapt_count', 'read_write', {
        wgsl: 'atomic<u32>',
        array: true,
    }),
    /** Os argumentos dos despachos indiretos das sondas de tela pelas vagas ocupadas (T058). */
    screenArgs: priv('gi_screen_args', 'read_write', { wgsl: 'u32', array: true }),
    screenWorkRead: priv('gi_screen_work', 'read', { wgsl: 'vec4f', array: true }),
    /**
     * Os acertos guardados das sondas de tela (spec 042): uma série por páginas do trabalho do `ProbeFlow`, uma página
     * por sonda, em palavras inteiras (`gi_screen_kept.wgsl`).
     */
    screenKept: priv('gi_screen_kept', 'read_write', { wgsl: 'u32', array: true }),
    /** A luz direta nos acertos da onda por raio (spec 034 T078; privada do `ProbeFlow`). */
    waveDirect: priv('gi_wave_light', 'read_write', { wgsl: 'vec4f', array: true }),
    waveDirectRead: priv('gi_wave_light_read', 'read', { wgsl: 'vec4f', array: true }),
    /** A amostra do espalhamento dos meios no trecho de cada raio da onda (T058): escrita no acerto, lida na luz direta. */
    waveScatter: priv('gi_wave_scatter', 'read_write', { wgsl: 'vec4f', array: true }),
    waveScatterRead: priv('gi_wave_scatter_read', 'read', { wgsl: 'vec4f', array: true }),
    /**
     * O cache de irradiância nas superfícies (spec 034, T059): o índice das células (chave, época, uso, normal, ponto e
     * lado) numa série por páginas do trabalho do `ProbeFlow`, em palavras atômicas.
     */
    cache: priv('gi_cache', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    /** Os valores do cache (a chave e a época, a resposta e a irradiância de cada rebatimento), em palavras inteiras. */
    cacheData: priv('gi_cache_data', 'read_write', { wgsl: 'vec4u', array: true }),
    cacheDataRead: priv('gi_cache_data_read', 'read', { wgsl: 'vec4u', array: true }),
    /** As células do cache atualizadas no quadro: a contagem na palavra 0 e a lista depois. */
    cacheList: priv('gi_cache_list', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    cacheListRead: priv('gi_cache_list_read', 'read', { wgsl: 'u32', array: true }),
    /** A média dos raios de cada célula atualizada no quadro, por rebatimento (w: a fração dos raios na média). */
    cacheFresh: priv('gi_cache_fresh', 'read_write', { wgsl: 'vec4f', array: true }),
    cacheFreshRead: priv('gi_cache_fresh_read', 'read', { wgsl: 'vec4f', array: true }),
    /**
     * Os acertos guardados das células do cache (spec 042): uma série por páginas do trabalho do `ProbeFlow`, uma página
     * por célula, em palavras inteiras (`gi_cache_kept.wgsl`).
     */
    cacheKept: priv('gi_cache_kept', 'read_write', { wgsl: 'u32', array: true }),
    /** O histórico do acúmulo (canal temporal, spec 037): a fatia do quadro (escrita) e a do anterior (lida). */
    screenHistory: wgslResource({
        name: 'gi_screen_history',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: { slot: 'giScreenHistory', lag: 0 },
    }),
    screenHistoryPrevious: wgslResource({
        name: 'gi_screen_history_previous',
        binding: { storage: 'read' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: { slot: 'giScreenHistory', lag: 1 },
    }),
    /** A luz e a cena que mudaram (canal temporal, spec 037; T060e): a fatia do quadro e a do anterior. */
    change: wgslResource({
        name: 'gi_change',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'giChange', lag: 0 },
    }),
    changePrevious: wgslResource({
        name: 'gi_change_previous',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'giChange', lag: 1 },
    }),
});

const R = giResources;

/** Endereçamento das sondas, mapeamento octaédrico, atlas e raios. */
export const giCommon = wgslModule({
    name: 'gi_common',
    source: giCommonSource,
    requires: [R.params, constants, octahedral],
});

/** Pesos das sondas num ponto (trilinear, voltada para a normal, Chebyshev) e as cascatas. */
export const giWeights = wgslModule({
    name: 'gi_weights',
    source: giWeightsSource,
    requires: [giCommon, R.params, R.probeTexture, R.visibilityAtlas, R.sampler],
});

/** Irradiância e radiância especular das sondas num ponto, pelos atlas filtrados (o desenho). */
export const giSample = wgslModule({
    name: 'gi_sample',
    source: giSampleSource,
    requires: [giCommon, giWeights, R.params, R.irradianceAtlas, R.radianceAtlas, R.sampler],
});

/** Irradiância de um rebatimento anterior num ponto, pelos buffers das sondas (os acertos). */
const giGeneration = wgslModule({
    name: 'gi_generation',
    source: giGenerationSource,
    requires: [color, giCommon, giWeights, R.params, R.generationsRead],
});

/** Luz direta no ponto atingido (sombra pela estrutura de raios). */
const giDirect = wgslModule({
    name: 'gi_direct',
    source: giDirectSource,
    requires: [random, R.params, closure, rayDirect],
});

/** Luz que sai de um ponto atingido: a direta, a emissão e o rebatimento anterior das sondas do mundo. */
const giShade = wgslModule({
    name: 'gi_shade',
    source: giShadeSource,
    requires: [giDirect, causticsCapable, giGeneration, closure, closureEval],
});

/** O slot do canal do histórico das sondas de tela no estágio das sondas (spec 037). */
export const giScreenHistorySlot = Object.freeze({
    giScreenHistory: slot.channel(GlobalIlluminationSchema, 'screenHistory'),
});

/** O slot do canal da luz e da cena que mudaram (spec 034, T060e; constituição VII). */
export const giChangeSlot = Object.freeze({
    giChange: slot.channel(GlobalIlluminationSchema, 'change'),
});

/** A luz ou a cena que mudou: as luzes guardadas e os quadros de resposta, na série (T060e). */
export const giChange = wgslModule({
    name: 'gi_change_detect',
    source: giChangeSource,
    requires: [
        WORKGROUP_SIZE.module,
        giParamsResource,
        lightStateRead,
        sharedConstant('GI_CHANGE_FRAMES', GI_CHANGE_FRAMES, 'u32').module,
        giResources.change,
        giResources.changePrevious,
    ],
});

/** O slot da série por páginas das sondas (spec 034, T060b): os carimbos, a época e a contagem de quadros. */
export const giProbesSlot = Object.freeze({
    giProbes: slot.channel(GlobalIlluminationSchema, 'probes'),
});

/** Os carimbos das sondas (a época em que cada uma foi escrita) e o relógio da série (`vec4u`: a época). */
export const giProbeSeries = Object.freeze({
    stamps: wgslResource({
        name: 'gi_probe_stamps',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'giProbes', part: 'stamps' },
    }),
    clock: wgslResource({
        name: 'gi_probe_clock',
        binding: { uniform: true },
        type: { wgsl: 'vec4u' },
        frequency: 'stage',
        provider: { slot: 'giProbes', part: 'clock' },
    }),
});

/** Sondas de tela: ladrilhos, buffer de trabalho e o raio da câmera ativa. */
const giScreenCommon = wgslModule({
    name: 'gi_screen_common',
    source: giScreenCommonSource,
    requires: [activeCameraResource, R.params, cameraSpace],
});

/** Histórico das sondas de tela: o layout e a busca da sonda do quadro anterior num ponto. */
const giScreenReproject = wgslModule({
    name: 'gi_screen_reproject',
    source: giScreenReprojectSource,
    requires: [
        activeCameraResource,
        temporalPieces,
        viewSpace,
        xformRigid,
        NONE.module,
        R.params,
        giScreenCommon,
        R.screenHistoryPrevious,
        camerasResource,
    ],
});

/** Colocação das sondas de tela pelo raio da câmera (na despacho dos acertos das sondas do mundo). */
const giScreenPlace = wgslModule({
    name: 'gi_screen_place',
    source: giScreenPlaceSource,
    requires: [NONE.module, R.params, giScreenCommon, giScreenReproject, rayScene, R.screenWork],
});

/** A amostra do espalhamento dos meios nos raios das sondas e a luz que o meio devolve (T058). */
const giWaveScatterSample = wgslModule({
    name: 'gi_wave_scatter_sample',
    source: giWaveScatterSource,
    requires: [NONE.module, R.params, giCommon, R.waveScatter],
});

/** Raios das sondas atualizadas no quadro. */
export const giProbeTrace = wgslModule({
    name: 'gi_probe_trace',
    source: giProbeTraceSource,
    requires: [
        giWaveScatterSample,
        WORKGROUP_SIZE.module,
        giCommon,
        giWeights,
        R.params,
        rayScene,
        rayHit,
        giShade,
        giScreenReproject,
        giScreenPlace,
        closureEval,
        sceneEnvironmentReady,
        rayWave,
        R.rays,
        R.waveDirectRead,
    ],
});

/** O teto dos pontos de luz das superfícies emissoras por quadro (spec 042, R9). */
const EMITTER_POINTS_LIMIT = sharedConstant('EMITTER_POINTS_LIMIT', GI_EMITTER_POINTS, 'u32');

/**
 * As superfícies emissoras como fonte (spec 042, R9): os pontos sorteados nelas a cada quadro entram na onda dos
 * acertos da iluminação global (o material de cada um avaliado pelo kernel da classe) e viram os pontos de luz do
 * quadro.
 */
export const giEmittersBuild = wgslModule({
    name: 'emitters_build',
    source: emittersBuildSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        random,
        color,
        octahedral,
        R.params,
        giCommon,
        giWaveScatterSample,
        rayScene,
        rayWave,
        closureEval,
        EMITTER_POINTS_LIMIT.module,
    ],
});

/** A irradiância das superfícies emissoras num ponto, pelos pontos de luz do quadro (spec 042, R9). */
const emittersLight = wgslModule({
    name: 'emitters_light',
    source: emittersLightSource,
    requires: [
        NONE.module,
        constants,
        random,
        color,
        octahedral,
        R.params,
        giCommon,
        rayScene,
        lightChoose,
        rayWaveResources.entriesIn,
        EMITTER_POINTS_LIMIT.module,
    ],
    structs: [RayWaveEntrySchema],
});

/**
 * A luz direta nos acertos da onda (spec 034 T078): o kernel que liga as luzes, a estrutura de raios e os contribuintes
 * da luz, fora dos que somam os rebatimentos.
 */
export const giWaveDirect = wgslModule({
    name: 'gi_wave_direct',
    source: giWaveDirectSource,
    requires: [
        random,
        mediumPhase,
        mediumLight,
        emittersLight,
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        giCommon,
        giShade,
        rayWaveResources.entriesIn,
        rayWaveResources.counts,
        R.waveDirect,
        R.waveScatterRead,
        rayVolumeScatterReady,
        rayVolumeTransmittanceReady,
    ],
    structs: [RayWaveEntrySchema],
});

/**
 * A transmitância dos volumes no trecho de cada raio da onda (spec 034, T060e): a marcha pela água num kernel só dela,
 * fora dos acertos (que ficam com os registradores da estrutura de raios).
 */
export const giWaveThrough = wgslModule({
    name: 'gi_wave_through',
    source: giWaveThroughSource,
    requires: [
        WORKGROUP_SIZE.module,
        R.params,
        giCommon,
        rayWaveResources.entries,
        rayWaveResources.counts,
        R.waveScatterRead,
        rayVolumeTransmittanceReady,
    ],
    structs: [RayWaveEntrySchema],
});

/** Histerese adaptativa das sondas (a regra de `reference/response.ts`). */
const giResponse = wgslModule({ name: 'gi_response', source: giResponseSource, requires: [color] });

/** Acúmulo dos raios nos mapas das sondas. */
export const giProbeBlend = wgslModule({
    name: 'gi_probe_blend',
    source: giProbeBlendSource,
    requires: [
        color,
        WORKGROUP_SIZE.module,
        giCommon,
        giResponse,
        R.params,
        R.probesWrite,
        R.raysRead,
        R.generations,
        R.radianceMap,
        R.visibilityMap,
        R.probeHysteresis,
        giProbeSeries.stamps,
        giProbeSeries.clock,
    ],
});

/** Estado e relocação das sondas. */
export const giProbeClassify = wgslModule({
    name: 'gi_probe_classify',
    source: giProbeClassifySource,
    requires: [
        WORKGROUP_SIZE.module,
        giCommon,
        R.params,
        R.probesWrite,
        R.raysRead,
        giProbeSeries.stamps,
        giProbeSeries.clock,
    ],
});

/** Cópia dos mapas para os atlas filtrados. */
export const giProbeAtlas = wgslModule({
    name: 'gi_probe_atlas',
    source: giProbeAtlasSource,
    requires: [
        color,
        WORKGROUP_SIZE.module,
        giCommon,
        R.params,
        R.probes,
        R.generationsRead,
        R.radianceMapRead,
        R.visibilityMapRead,
        R.irradianceOut,
        R.radianceOut,
        R.visibilityOut,
        R.probeOut,
        giProbeSeries.stamps,
        giProbeSeries.clock,
    ],
});

/**
 * As direções dos raios das sondas de tela (spec 034, T051): metade em cosseno, metade guiada pela radiância da sonda do
 * mundo de maior peso, com o peso MIS de cada raio.
 */
export const giScreenGuide = wgslModule({
    name: 'gi_screen_guide',
    source: giScreenGuideSource,
    requires: [
        random,
        basis,
        sampling,
        color,
        WORKGROUP_SIZE.module,
        R.params,
        giCommon,
        giWeights,
        giScreenCommon,
        R.radianceMapRead,
        R.screenWork,
        R.screenArgs,
    ],
});

/**
 * As sondas de tela extras (spec 034, T058): as posições a meio ladrilho que as sondas dos ladrilhos não cobrem (a dobra,
 * a borda) ganham uma sonda numa vaga.
 */
export const giScreenAdapt = wgslModule({
    name: 'gi_screen_adapt',
    source: giScreenAdaptSource,
    requires: [
        activeCameraResource,
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        giScreenCommon,
        giScreenReproject,
        rayScene,
        camerasResource,
        R.screenWork,
        R.screenAdaptCount,
        R.screenArgs,
    ],
});

/**
 * O cache de irradiância nas superfícies (spec 034, T059): a chave de um ponto, a busca e a inserção, a seleção das
 * células do quadro e o acúmulo delas.
 */
export const giCache = wgslModule({
    name: 'gi_surface_cache',
    source: giCacheSource,
    requires: [
        activeCameraResource,
        WORKGROUP_SIZE.module,
        NONE.module,
        random,
        R.params,
        giCommon,
        giResponse,
        camerasResource,
        giProbeSeries.clock,
        R.cache,
        R.cacheData,
        R.cacheDataRead,
        R.cacheList,
        R.cacheListRead,
        R.cacheFreshRead,
    ],
});

/** Os acertos guardados das sondas de tela (spec 042): o layout da página de cada sonda, a validade e os acessos. */
const giScreenKept = wgslModule({
    name: 'gi_screen_kept_layout',
    source: giScreenKeptSource,
    requires: [octahedral, R.params, giProbeSeries.clock, R.screenKept],
});

/** Raios das sondas de tela. */
export const giScreenTrace = wgslModule({
    name: 'gi_screen_trace',
    source: giScreenTraceSource,
    requires: [
        random,
        giWaveScatterSample,
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        giCommon,
        giScreenCommon,
        giScreenReproject,
        rayScene,
        rayHit,
        giShade,
        giDirect,
        closureEval,
        sceneEnvironmentReady,
        rayWave,
        R.screenWork,
        R.waveDirectRead,
        giCache,
        giScreenKept,
    ],
});

/** Raios do cache de irradiância nas superfícies (T059), na rodada da onda depois dos das sondas de tela. */
export const giCacheTrace = wgslModule({
    name: 'gi_surface_cache_trace',
    source: giCacheTraceSource,
    requires: [giScreenTrace, basis, sampling, giCache, R.cacheFresh],
});

/**
 * Os acertos guardados das células do cache (spec 042): a página de cada célula na série e os kernels que a copiam para
 * a saída do quadro e de volta (os dos raios não ligam a série).
 */
export const giCacheKept = wgslModule({
    name: 'gi_cache_kept_series',
    source: giCacheKeptSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        giProbeSeries.clock,
        giCache,
        R.cacheKept,
        R.cacheFresh,
    ],
});

/** Acúmulo das sondas de tela e a vista-projeção para o quadro seguinte. */
export const giScreenResolve = wgslModule({
    name: 'gi_screen_resolve',
    source: giScreenResolveSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        giScreenCommon,
        giScreenReproject,
        giResponse,
        temporalPieces,
        camerasResource,
        R.screenHistory,
        R.screenWorkRead,
        giCommon,
        R.screenProbeOut,
        R.screenIrradianceOut,
        R.screenFilter,
        R.screenFilterStep,
        color,
    ],
});

/** Irradiância das sondas de tela num ponto, com a confiança (o desenho). */
export const giScreenSample = wgslModule({
    name: 'gi_screen_sample',
    source: giScreenSampleSource,
    requires: [
        activeCameraResource,
        viewSpace,
        R.params,
        giCommon,
        camerasResource,
        R.screenProbe,
        R.screenIrradiance,
    ],
});
