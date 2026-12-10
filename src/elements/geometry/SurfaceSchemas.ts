import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Geometria diferencial por vértice (spec 010): primeira forma (E, F, G e o determinante EG − F²), segunda forma
 * (L, M, N), curvaturas (gaussiana, média e principais k₁ ≥ k₂, sinal convexo positivo) e a direção principal de k₁
 * (xyz; w = 1 válida, 0 em ponto umbílico ou degenerado). Pool `SurfaceDiff`, escrito só pela GPU.
 */
export const SurfaceDiffSchema = new StructSchema('SurfaceDiff', {
    metric: FieldType.vec4f,
    second: FieldType.vec4f,
    curvature: FieldType.vec4f,
    principal: FieldType.vec4f,
});

/**
 * Parâmetros da avaliação de uma superfície (spec 009): grade, domínio, tempo, passos das diferenças centrais, slot do
 * registro da função, a superfície pronta (tipo e valores) e o slot do registro da função de deslocamento (spec 011).
 */
export const SurfaceParamsSchema = new StructSchema(
    'SurfaceParams',
    {
        nu: FieldType.u32,
        nv: FieldType.u32,
        record_slot: FieldType.u32,
        preset: FieldType.u32,
        u0: FieldType.f32,
        u1: FieldType.f32,
        v0: FieldType.f32,
        v1: FieldType.f32,
        /** Sem uso desde a spec 042: o tempo da avaliação é o do relógio da cena (`time.simulated`) nos kernels. */
        _time_pad: FieldType.f32,
        h_u: FieldType.f32,
        h_v: FieldType.f32,
        /** Primeiro slot do pool `SurfaceDiff` da superfície (spec 010; 0 sem geometria diferencial). */
        diff_first: FieldType.u32,
        preset_a: FieldType.vec4f,
        /** Slot do registro da `DisplacementFunction` da superfície (spec 011; 0 sem ela). */
        displacement_slot: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * Parâmetros da malha adaptativa (spec 010): retalhos, nível máximo, orçamento de triângulos, a
 * transformação (slot no pool; a câmera ativa é de `active_camera`), início da geometria diferencial, modo sem desenho indireto (todos no nível máximo),
 * domínios periódicos, lado da grade do nível máximo (2^L + 1), tolerância de corda (m) e fração da tela por segmento.
 * Numa vista (spec 041, R20; `view` = 1): o slot da entidade da vista no pool dela (`view_slot`: `CameraMatrices` ou
 * `ShadowMatrix`), o erro de corda e o menor segmento em texels do nível do mapa (`view_error`, `view_segment`), o
 * primeiro registro da vista na série dos níveis (`levels_base`), se o registro do quadro anterior vale
 * (`levels_valid`) e a emissão forçada de todos os retalhos (`force`).
 */
export const SurfaceAdaptParamsSchema = new StructSchema(
    'SurfaceAdaptParams',
    {
        patches_u: FieldType.u32,
        patches_v: FieldType.u32,
        max_level: FieldType.u32,
        budget: FieldType.u32,
        /** Na vista de uma luz: qual dos referenciais do mapa (um por vista do quadro, a partir de `view_slot`). */
        view_index: FieldType.u32,
        transform_slot: FieldType.u32,
        diff_first: FieldType.u32,
        force_max: FieldType.u32,
        periodic_u: FieldType.u32,
        periodic_v: FieldType.u32,
        side: FieldType.u32,
        view: FieldType.u32,
        tolerance: FieldType.f32,
        screen: FieldType.f32,
        view_error: FieldType.f32,
        view_segment: FieldType.f32,
        view_slot: FieldType.u32,
        levels_base: FieldType.u32,
        levels_valid: FieldType.u32,
        force: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);
