import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Pool do material de rastro das partículas (spec 047, T041), lido como `array<ParticleTrailMaterial>`: a cor, a
 * meia-largura da fita na cabeça em unidades de mundo (`radius`, o mesmo nome do raio do sprite: o recorte lê os dois
 * do mesmo jeito), a duração do rastro (s), a emissão (a cor vezes ela, em nits) e o alcance do rastro para o recorte
 * (m: o comprimento que a fita pode ter atrás da partícula).
 */
export const ParticleTrailMaterialSchema = new StructSchema('ParticleTrailMaterial', {
    color: FieldType.vec4f,
    radius: FieldType.f32,
    duration: FieldType.f32,
    emission: FieldType.f32,
    reach: FieldType.f32,
});
