import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Pool do material de malha das partículas (spec 047, T040), lido como `array<ParticleMeshMaterial>`: a cor, a escala
 * da malha em unidades de mundo por unidade do objeto (`radius`, o mesmo nome do raio do sprite: o recorte lê os dois
 * do mesmo jeito), a rugosidade, a metalicidade e o raio da esfera que envolve a malha, em unidades do objeto.
 */
export const ParticleMeshMaterialSchema = new StructSchema('ParticleMeshMaterial', {
    color: FieldType.vec4f,
    radius: FieldType.f32,
    roughness: FieldType.f32,
    metallic: FieldType.f32,
    bound: FieldType.f32,
});
