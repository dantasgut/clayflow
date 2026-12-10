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
        /**
         * O slot da matriz de mundo da entidade (pool `WorldTransform`, spec 044); `NONE` sem `Transform`. A malha é
         * desenhada por essa matriz, e os vértices saem no espaço do objeto: a posição, a rotação e a escala da
         * entidade (e as dos pais dela) desfeitas na GPU, pela diferença exata de blocos.
         */
        transformSlot: FieldType.u32,
        _pad2: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);
