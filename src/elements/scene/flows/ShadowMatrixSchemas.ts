import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { EntityRecordDeclaration } from '../../../scene/flows/slots';
import { Light } from '../Light';
import { ShadowMap } from '../ShadowMap';

/** Registro de cada luz com mapa de sombra (spec 007; spec 013: direcional, de foco e pontual): slot da luz e do mapa. */
export const ShadowRecordSchema = new StructSchema('ShadowRecord', {
    lightSlot: FieldType.u32,
    shadowSlot: FieldType.u32,
});

/** Lista dos mapas vivos (grupo único da C2): o estágio percorre só luzes que projetam. */
export const ShadowMatrixInstanceSchema = new StructSchema('ShadowMatrixInstance', {
    record: FieldType.u32,
});

/**
 * Parâmetros do estágio, escritos só por evento: início e tamanho da lista, quantas posições tem a sequência da amostra
 * (0 sem o antisserrilhado temporal nem a acumulação: sem rotação da penumbra nem deslocamento dentro do texel) e a
 * altura do alvo em pixels (o pixel da câmera para o nível das vistas em perspectiva pela resolução na tela, spec 013).
 * A posição da sequência no quadro, a lente da câmera e a continuidade da série são da GPU (`shadow_matrix.wgsl`).
 */
export const ShadowMatrixParamsSchema = new StructSchema(
    'ShadowMatrixParams',
    {
        first: FieldType.u32,
        count: FieldType.u32,
        sequence: FieldType.u32,
        canvas_height: FieldType.f32,
    },
    { addressSpace: 'uniform' },
);

/** Declaração do registro `ShadowRecord` (slots dos descritores `light` e `shadowmap`). */
export const shadowRecord: EntityRecordDeclaration = {
    schema: ShadowRecordSchema,
    fields: {
        lightSlot: [Light, 'light'],
        shadowSlot: [ShadowMap, 'shadowmap'],
    },
};
