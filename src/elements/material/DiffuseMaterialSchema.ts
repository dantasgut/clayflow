import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Pool do material das partículas secundárias (cores, raios e espessura óptica por tipo: spray, espuma, bolha), spec 010. */
export const DiffuseMaterialSchema = new StructSchema('DiffuseMaterial', {
    spray_color: FieldType.vec4f,
    foam_color: FieldType.vec4f,
    bubble_color: FieldType.vec4f,
    /** Os raios (m) da mancha do spray, da espuma e da bolha, e o menor raio desenhado, em pixels. */
    radii: FieldType.vec4f,
    /** A espessura óptica no centro da mancha de uma partícula: spray, espuma, bolha, —. */
    thickness: FieldType.vec4f,
});
