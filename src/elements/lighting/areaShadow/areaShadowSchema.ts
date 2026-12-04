import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/**
 * Luzes de área com sombra, no máximo: uma por canal (r, g, b, a) de cada um dos dois jogos de alvos — as quatro
 * primeiras no primeiro, as outras no segundo (`*_b`), que só é traçado e filtrado com mais de quatro.
 */
export const AREA_SHADOW_MAX_LIGHTS = 8;
/** Formato da fração visível (um canal por luz). */
export const AREA_SHADOW_FORMAT: GPUTextureFormat = 'rgba16float';
/** Formato do ponto de mundo de cada texel (xyz; w: se vale, ou os quadros do histórico). */
export const AREA_SHADOW_POINT_FORMAT: GPUTextureFormat = 'rgba32float';
/** Quadros da média temporal. */
export const AREA_SHADOW_HISTORY = 32;
/** Os canais temporais (spec 037): a média e o ponto com os quadros do histórico. */
export const AREA_SHADOW_CHANNELS = ['accumulated', 'accumulated_b', 'history'] as const;
/** Os alvos sem histórico: o traçado do quadro, o ponto de cada texel e o par das passadas do filtro. */
export const AREA_SHADOW_TARGETS = [
    'traced',
    'point',
    'work',
    'output',
    'traced_b',
    'work_b',
    'output_b',
] as const;

/** Parâmetros da sombra das luzes de área (uniform `AreaShadow`; a câmera é a ativa, `active_camera`): as luzes vivas e os quadros da média. */
export const AreaShadowSchema = new StructSchema(
    'AreaShadow',
    {
        _pad1: FieldType.u32,
        count: FieldType.u32,
        history_max: FieldType.f32,
        _pad0: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);
