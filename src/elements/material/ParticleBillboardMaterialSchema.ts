import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Pool do material de cartão das partículas (spec 047, T037), lido como `array<ParticleBillboardMaterial>`: a cor, a
 * meia-altura do cartão em unidades de mundo (`radius`, o mesmo nome do raio do sprite: o recorte lê os dois do mesmo
 * jeito), a razão largura/altura, a rugosidade da superfície e o corte da opacidade (abaixo dele o pixel não é
 * desenhado).
 */
export const ParticleBillboardMaterialSchema = new StructSchema('ParticleBillboardMaterial', {
    color: FieldType.vec4f,
    radius: FieldType.f32,
    aspect: FieldType.f32,
    roughness: FieldType.f32,
    cutoff: FieldType.f32,
});
