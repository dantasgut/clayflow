import { wgslModule } from '../../../scene/shaders/WgslModule';
import { slot } from '../../../scene/flows/slots';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import areaShadowTraceSource from '../../gpu/wgsl/area_shadow/area_shadow_trace.wgsl?raw';
import areaShadowDepthSingleSource from '../../gpu/wgsl/area_shadow/area_shadow_depth_single.wgsl?raw';
import areaShadowDepthMsSource from '../../gpu/wgsl/area_shadow/area_shadow_depth_ms.wgsl?raw';
import areaShadowTemporalSource from '../../gpu/wgsl/area_shadow/area_shadow_temporal.wgsl?raw';
import areaShadowFilterSource from '../../gpu/wgsl/area_shadow/area_shadow_filter.wgsl?raw';
import areaShadowAtrousASource from '../../gpu/wgsl/area_shadow/area_shadow_atrous_a.wgsl?raw';
import areaShadowAtrousBSource from '../../gpu/wgsl/area_shadow/area_shadow_atrous_b.wgsl?raw';
import areaShadowReadSource from '../../gpu/wgsl/area_shadow/area_shadow_read.wgsl?raw';
import { random, viewSpace } from '../../gpu/shaders/math';
import { rayScene } from '../../raytrace/shaders';
import { Camera } from '../../scene/Camera';
import { Light } from '../../scene/Light';
import { lightIncoming } from '../../scene/lightSource/shaders';
import { lightStateRead } from '../../scene/lightState/shaders';
import {
    activeCameraResource,
    camerasResource,
    lightsResource,
    timeResource,
} from '../../scene/resources';
import { AREA_SHADOW_FORMAT, AREA_SHADOW_POINT_FORMAT, AreaShadowSchema } from './areaShadowSchema';

/**
 * Parâmetros do `AreaShadowFlow` (uniform): a câmera, as luzes de área com sombra (quantas e o slot de cada uma no pool
 * `Light`, na ordem dos canais), o quadro (a posição da sequência do sorteio) e os quadros da média temporal de cada luz.
 */
export const AreaShadowParamsSchema = new StructSchema(
    'AreaShadowParams',
    {
        _pad1: FieldType.u32,
        count: FieldType.u32,
        _pad2: FieldType.u32,
        _pad0: FieldType.u32,
        lights: FieldType.vec4u,
        /** As luzes do segundo jogo de alvos (da quinta à oitava). */
        lights_b: FieldType.vec4u,
        history: FieldType.vec4f,
    },
    { addressSpace: 'uniform' },
);

/** Os canais temporais da sombra das luzes de área (spec 037): a média e o ponto com os quadros. */
export const areaShadowSlots = Object.freeze({
    areaShadowAccumulated: slot.channel(AreaShadowSchema, 'accumulated', { optional: true }),
    areaShadowAccumulatedB: slot.channel(AreaShadowSchema, 'accumulated_b', { optional: true }),
    areaShadowHistory: slot.channel(AreaShadowSchema, 'history', { optional: true }),
});

/**
 * O que o quadro seguinte lê (spec 037; constituição VII): o ponto de cada texel e a fração filtrada dos dois jogos,
 * canais temporais — o `AreaShadowFlow` escreve a fatia do quadro, e quem compõe a leitura (`area_shadow_read`: o
 * desenho, a névoa) lê a anterior.
 */
export const areaShadowReadSlots = Object.freeze({
    areaShadowPoint: slot.channel(AreaShadowSchema, 'point', { optional: true }),
    areaShadowOutput: slot.channel(AreaShadowSchema, 'output', { optional: true }),
    areaShadowOutputB: slot.channel(AreaShadowSchema, 'output_b', { optional: true }),
});

const read = (name: string): WgslResource =>
    wgslResource({
        name,
        binding: { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: 'private',
    });

const write = (name: string, format: GPUTextureFormat): WgslResource =>
    wgslResource({
        name,
        binding: { storageTexture: { format, access: 'write' } },
        frequency: 'stage',
        provider: 'private',
    });

const series = (
    name: string,
    channel: keyof typeof areaShadowSlots | keyof typeof areaShadowReadSlots,
    lag: 0 | 1,
    format?: GPUTextureFormat,
): WgslResource =>
    wgslResource({
        name,
        binding:
            format === undefined
                ? { texture: { sample: 'f32' } }
                : { storageTexture: { format, access: 'write' } },
        frequency: 'stage',
        provider: { slot: channel, lag },
    });

/** Recursos do `AreaShadowFlow` (privados dele, salvo os canais temporais, pelos slots). */
export const areaShadowResources = Object.freeze({
    params: wgslResource({
        name: 'asp',
        binding: { uniform: true },
        type: { schema: AreaShadowParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    depth: wgslResource({
        name: 'scene_depth',
        binding: { texture: { sample: 'depth' } },
        frequency: 'stage',
        provider: 'private',
    }),
    depthMs: wgslResource({
        name: 'scene_depth',
        binding: { texture: { sample: 'depth', multisampled: true } },
        frequency: 'stage',
        provider: 'private',
    }),
    tracedOut: write('as_traced_out', AREA_SHADOW_FORMAT),
    pointOut: series('as_point_out', 'areaShadowPoint', 0, AREA_SHADOW_POINT_FORMAT),
    traced: read('as_traced'),
    point: series('as_point', 'areaShadowPoint', 0),
    accumulatedPrev: series('as_accumulated_prev', 'areaShadowAccumulated', 1),
    accumulatedOut: series('as_accumulated_out', 'areaShadowAccumulated', 0, AREA_SHADOW_FORMAT),
    accumulatedNow: series('as_accumulated_now', 'areaShadowAccumulated', 0),
    historyPrev: series('as_history_prev', 'areaShadowHistory', 1),
    historyOut: series('as_history_out', 'areaShadowHistory', 0, AREA_SHADOW_POINT_FORMAT),
    historyNow: series('as_history_now', 'areaShadowHistory', 0),
    workOut: write('as_work_out', AREA_SHADOW_FORMAT),
    work: read('as_work'),
    outputOut: series('as_output_out', 'areaShadowOutput', 0, AREA_SHADOW_FORMAT),
    // O segundo jogo (as luzes além da quarta).
    tracedOutB: write('as_traced_b_out', AREA_SHADOW_FORMAT),
    tracedB: read('as_traced_b'),
    accumulatedPrevB: series('as_accumulated_b_prev', 'areaShadowAccumulatedB', 1),
    accumulatedOutB: series(
        'as_accumulated_b_out',
        'areaShadowAccumulatedB',
        0,
        AREA_SHADOW_FORMAT,
    ),
    accumulatedNowB: series('as_accumulated_b_now', 'areaShadowAccumulatedB', 0),
    workOutB: write('as_work_b_out', AREA_SHADOW_FORMAT),
    workB: read('as_work_b'),
    outputOutB: series('as_output_b_out', 'areaShadowOutputB', 0, AREA_SHADOW_FORMAT),
});

const R = areaShadowResources;

const depthOf = (multisampled: boolean) =>
    wgslModule({
        name: multisampled ? 'area_shadow_depth_ms' : 'area_shadow_depth_single',
        source: multisampled ? areaShadowDepthMsSource : areaShadowDepthSingleSource,
        requires: [multisampled ? R.depthMs : R.depth],
    });

const traceOf = (multisampled: boolean) =>
    wgslModule({
        name: multisampled ? 'area_shadow_trace_ms' : 'area_shadow_trace',
        source: areaShadowTraceSource,
        requires: [
            activeCameraResource,
            timeResource,
            viewSpace,
            random,
            camerasResource,
            lightsResource,
            lightIncoming,
            rayScene,
            R.params,
            depthOf(multisampled),
            R.tracedOut,
            R.tracedOutB,
            R.pointOut,
        ],
        structs: [AreaShadowParamsSchema, Camera.matricesSchema, Light.frameSchema],
    });

const filter = wgslModule({
    name: 'area_shadow_filter',
    source: areaShadowFilterSource,
    requires: [R.point, R.historyNow],
});

/** Os kernels da sombra das luzes de área: o traçado (sem e com amostras na profundidade), a média no tempo e o filtro. */
export const areaShadow = Object.freeze({
    trace: traceOf(false),
    traceMs: traceOf(true),
    temporal: wgslModule({
        name: 'area_shadow_temporal',
        source: areaShadowTemporalSource,
        requires: [
            activeCameraResource,
            viewSpace,
            camerasResource,
            lightStateRead,
            R.params,
            R.traced,
            R.point,
            R.accumulatedPrev,
            R.historyPrev,
            R.accumulatedOut,
            R.historyOut,
            R.tracedB,
            R.accumulatedPrevB,
            R.accumulatedOutB,
        ],
        structs: [AreaShadowParamsSchema, Camera.matricesSchema],
    }),
    atrousA: wgslModule({
        name: 'area_shadow_atrous_a',
        source: areaShadowAtrousASource,
        requires: [filter, R.params, R.accumulatedNow, R.workOut, R.accumulatedNowB, R.workOutB],
        structs: [AreaShadowParamsSchema],
    }),
    atrousB: wgslModule({
        name: 'area_shadow_atrous_b',
        source: areaShadowAtrousBSource,
        requires: [filter, R.params, R.work, R.outputOut, R.workB, R.outputOutB],
        structs: [AreaShadowParamsSchema],
    }),
});

const consumed = (name: string, channel: keyof typeof areaShadowReadSlots): WgslResource =>
    wgslResource({
        name,
        binding: { texture: { sample: 'f32' } },
        frequency: 'frame',
        provider: { slot: channel, lag: 1 },
    });

/** O que o desenho lê: a fração filtrada e o ponto de cada texel (os do quadro anterior) e os parâmetros. */
export const areaShadowRead = wgslModule({
    name: 'area_shadow_read',
    source: areaShadowReadSource,
    requires: [
        activeCameraResource,
        viewSpace,
        random,
        timeResource,
        camerasResource,
        lightsResource,
        lightIncoming,
        rayScene,
        wgslResource({
            name: 'area_shadow',
            binding: { uniform: true },
            type: { schema: AreaShadowSchema },
            frequency: 'frame',
            provider: { consumer: 'AreaShadow.params' },
        }),
        consumed('area_shadow_output', 'areaShadowOutput'),
        consumed('area_shadow_output_b', 'areaShadowOutputB'),
        consumed('area_shadow_point', 'areaShadowPoint'),
    ],
    structs: [AreaShadowSchema],
});
