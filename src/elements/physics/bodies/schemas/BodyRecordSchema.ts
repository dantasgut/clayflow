import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * O registro de um corpo de partículas (spec 045, R2), um por corpo, em pool: a faixa das partículas dele no pool do
 * solver (`first`, `count`), o slot do material mecânico (`NONE`: o padrão da cena), as marcas e o tempo em repouso.
 * Cada partícula guarda o slot deste registro no quarto componente do bloco dela (`block.w`): os programas chegam ao
 * material por `material_of(body_of(i))`, sem ligação a mais por partícula. 32 bytes.
 */
export const BodyRecordSchema = new StructSchema('BodyRecord', {
    /** A primeira partícula do corpo no pool do solver (resolvida pela C2). */
    first: FieldType.u32,
    /** Partículas do corpo. */
    count: FieldType.u32,
    /** O slot do `MechanicalMaterial` do corpo, ou `NONE` (o material padrão). */
    material: FieldType.u32,
    /** Marcas do corpo (`BODY_FLAG`). */
    flags: FieldType.u32,
    /** Tempo seguido em repouso (s). */
    rest_time: FieldType.f32,
    /**
     * A maior velocidade de uma partícula do corpo (m/s; spec 045, T038): os solvers por posição grampeiam acima dela
     * (a colisão funda que lançaria a partícula); 0 sem limite. As grampeadas aparecem na série de energia (`clamped`).
     */
    max_speed: FieldType.f32,
    _pad1: FieldType.u32,
    _pad2: FieldType.u32,
});

/** As marcas de um corpo no registro dele (`BodyRecord.flags`). */
export const BODY_FLAG = Object.freeze({
    /** O corpo dorme: o solver não o avança até um contato ou uma força acordá-lo. */
    asleep: 1,
    /** O movimento é dado de fora (a pose é escrita, não resolvida); empurra os outros e não é empurrado. */
    kinematic: 2,
    /** O corpo não se move. */
    fixed: 4,
} as const);
