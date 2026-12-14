import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { FEM_MAX_COLORS } from '../bodies/schemas/FEMElementSchema';

/**
 * O volume de um tetraedro no XPBD (spec 045, T073): C = V − V₀, com V = (b − a)·((c − a) × (d − a)) / 6 o volume com
 * sinal, resolvida pelo grupo de trabalho do corpo junto das arestas, uma cor depois da outra
 * (`volume_solve.wgsl`). A complacência é a da compressão do material, V₀/K (K = E / 3(1 − 2ν)). Os índices são slots
 * do pool de partículas (resolvidos pela C2 a partir dos do corpo).
 */
export const VolumeConstraintSchema = new StructSchema('VolumeConstraint', {
    a: FieldType.u32,
    b: FieldType.u32,
    c: FieldType.u32,
    d: FieldType.u32,
    /** O volume de repouso com sinal (m³). */
    rest_volume: FieldType.f32,
    /** A complacência (m³/Pa, por V₀/K). */
    compliance: FieldType.f32,
    /** A cor do tetraedro no corpo. */
    color: FieldType.u32,
    /** O multiplicador acumulado no substep (escrito pela GPU; 0 na criação). */
    lambda: FieldType.f32,
});

/** O teto das cores dos volumes de um corpo: o mesmo dos tetraedros do FEM (a mesma vizinhança). */
export const XPBD_VOLUME_COLORS = FEM_MAX_COLORS;
