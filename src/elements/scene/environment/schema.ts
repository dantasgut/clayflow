import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/**
 * Parâmetros da imagem do mundo (`EnvironmentMap`): a intensidade, o giro, se é o fundo visível e a escala que devolve
 * aos texels o valor da imagem (spec 042, T058: a imagem acima da meia precisão é guardada dividida por ela).
 */
export const EnvironmentMapSchema = new StructSchema('EnvironmentMap', {
    intensity: FieldType.f32,
    yaw: FieldType.f32,
    background: FieldType.u32,
    scale: FieldType.f32,
});
