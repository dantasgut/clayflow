import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Pool do material de sprites (cor e raio em unidades de mundo), lido como `array<PointSpriteMaterial>` (spec 008). */
export const PointSpriteMaterialSchema = new StructSchema('PointSpriteMaterial', {
    color: FieldType.vec4f,
    radius: FieldType.f32,
    /** A intensidade da luz que cada partícula emite (0: não emite). */
    emission: FieldType.f32,
    /** De onde vem a cor da emissão: 0 a cor da partícula, 1 o corpo negro à temperatura dela. */
    emissionFrom: FieldType.f32,
    _pad2: FieldType.f32,
});
