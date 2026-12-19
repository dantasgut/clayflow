import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

// O registro dos atributos por vértice que a geometria de um grafo leva até o material (spec 049, D6): um pool lido
// pelo desenho, o molde da geometria diferencial das superfícies.

/** O registro por vértice: dois `vec4f` (oito números). */
export const VertexAttributesSchema = new StructSchema('VertexAttributes', {
    a: FieldType.vec4f,
    b: FieldType.vec4f,
});

/** Números por vértice que chegam ao material. */
export const VERTEX_ATTRIBUTE_FLOATS = 8;
