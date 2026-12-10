import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { EntityRecordDeclaration } from '../../../scene/flows/slots';
import { Light } from '../Light';
import { ShadowMap } from '../ShadowMap';

/** Registro de cada luz com mapa de sombra (spec 007; spec 013: direcional, de foco e pontual): slot da luz e do mapa. */
export const ShadowRecordSchema = new StructSchema('ShadowRecord', {
    lightSlot: FieldType.u32,
    shadowSlot: FieldType.u32,
    /** O primeiro referencial do mapa no pool `ShadowMatrix` (um por vista do quadro, em slots seguidos). */
    matrixSlot: FieldType.u32,
});

/** Lista dos mapas vivos (grupo único da C2): o estágio percorre só luzes que projetam. */
export const ShadowMatrixInstanceSchema = new StructSchema('ShadowMatrixInstance', {
    record: FieldType.u32,
});

/**
 * Parâmetros do estágio, escritos só por evento: início e tamanho da lista, quantas posições tem a sequência da amostra
 * (0 sem o antisserrilhado temporal nem a acumulação: sem rotação da penumbra nem deslocamento dentro do texel) e a
 * altura do alvo em pixels (o pixel da câmera para o nível das vistas em perspectiva pela resolução na tela, spec 013).
 * E a continuidade da série dos referenciais (`continuous`): a idade que a série temporal guarda, reescrita só quando
 * muda. A posição da sequência no quadro e a lente da câmera são da GPU (`shadow_matrix.wgsl`).
 */
export const ShadowMatrixParamsSchema = new StructSchema(
    'ShadowMatrixParams',
    {
        first: FieldType.u32,
        count: FieldType.u32,
        sequence: FieldType.u32,
        canvas_height: FieldType.f32,
        /** O referencial do quadro anterior foi gravado no quadro imediatamente anterior (a idade da série temporal). */
        continuous: FieldType.u32,
        /** As vistas do quadro (spec 044, US6): um referencial por luz e por vista. */
        views: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
        /**
         * O slot da câmera de cada vista com alvo no pool das matrizes, pelo índice da vista (o 0, a principal, é a
         * câmera ativa); `NONE` na vista sem câmera no pool.
         */
        cameras0: FieldType.vec4u,
        cameras1: FieldType.vec4u,
        cameras2: FieldType.vec4u,
        cameras3: FieldType.vec4u,
    },
    { addressSpace: 'uniform' },
);

/** Declaração do registro `ShadowRecord` (slots dos descritores `light` e `shadowmap`). */
export const shadowRecord: EntityRecordDeclaration = {
    schema: ShadowRecordSchema,
    fields: {
        lightSlot: [Light, 'light'],
        shadowSlot: [ShadowMap, 'shadowmap'],
        matrixSlot: [ShadowMap, 'matrix'],
    },
};
