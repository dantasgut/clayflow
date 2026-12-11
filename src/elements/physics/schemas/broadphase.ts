import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/** Par candidato da broadphase (spec 007): corpo e slot do collider no pool da sua forma. */
export const CandidatePairSchema = new StructSchema('CandidatePair', {
    body: FieldType.u32,
    slot: FieldType.u32,
});

/**
 * Parâmetros dos pares candidatos entre formas (spec 046, R4; uniform `collision_pairs`): a capacidade de pares por
 * tipo de forma e a margem do movimento do subpasso (`margin_scale × (|v| + |ω|·R) · dt_sub + skin`).
 */
export const CollisionPairParamsSchema = new StructSchema(
    'CollisionPairParams',
    {
        pair_capacity: FieldType.u32,
        /** Substeps por passo: a duração de um sai do relógio da cena (`time_substep_dt`). */
        substeps: FieldType.u32,
        margin_scale: FieldType.f32,
        skin: FieldType.f32,
        /** O eixo da varredura e poda (0 x, 1 y, 2 z). */
        axis: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** Contagens de pares candidatos por forma, o excedente e a maior margem (atômicos), zerados a cada subpasso. */
export const CandidatePairCountsSchema = new StructSchema('CandidatePairCounts', {
    boxes: FieldType.atomicU32,
    spheres: FieldType.atomicU32,
    overflow: FieldType.atomicU32,
    /** A maior margem de movimento do subpasso (os bits de um f32 positivo; a varredura e poda). */
    margin: FieldType.atomicU32,
});

/** Argumentos do despacho indireto da narrowphase (grupos x/y/z das caixas e das esferas). */
export const NarrowphaseDispatchSchema = new StructSchema('NarrowphaseDispatch', {
    box_x: FieldType.u32,
    box_y: FieldType.u32,
    box_z: FieldType.u32,
    _pad0: FieldType.u32,
    sphere_x: FieldType.u32,
    sphere_y: FieldType.u32,
    sphere_z: FieldType.u32,
    _pad1: FieldType.u32,
});
