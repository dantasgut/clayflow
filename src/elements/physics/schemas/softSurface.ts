import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/**
 * Parâmetros da superfície de um corpo mole (spec 008, uniform com uma região por corpo): início da faixa do corpo no
 * pool de partículas, layout do registro em `vec4f` (stride e deslocamento do campo `pos`) e o tamanho da malha.
 */
export const SoftSurfaceParamsSchema = new StructSchema(
    'SoftSurfaceParams',
    {
        first: FieldType.u32,
        strideVec4: FieldType.u32,
        posOffsetVec4: FieldType.u32,
        vertexCount: FieldType.u32,
        triangleCount: FieldType.u32,
        /** Deslocamento do campo `block` da partícula (spec 044); `NONE` sem ele (o bloco 0). */
        blockOffsetVec4: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
        /**
         * A posição do `Transform` da entidade em duas partes (spec 044): os vértices saem relativos a ela, pela
         * diferença exata — a malha é desenhada por esse `Transform` (com a identidade, as posições de mundo de sempre).
         */
        block: FieldType.vec4i,
        origin: FieldType.vec4f,
    },
    { addressSpace: 'uniform' },
);
