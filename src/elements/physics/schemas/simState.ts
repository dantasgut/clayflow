import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

// Estado interno dos estágios de física em buffers de storage (spec 005, R5).

/**
 * A linha do solve de um contato do solver rígido (spec 046, R7): os dois corpos, os impulsos acumulados (normal e
 * tangentes), as diagonais de Delassus, a restituição do par, a folga efetiva, o peso do contato no par e o impulso de
 * rolamento. A geometria do contato (ponto, normal, profundidade, feição) é o registro `CollisionContact`, no mesmo
 * índice.
 */
export const RBContactSchema = new StructSchema('RBContact', {
    rb_idx: FieldType.u32,
    rb_idx_b: FieldType.u32,
    lambda_n: FieldType.f32,
    lambda_tx: FieldType.f32,
    lambda_ty: FieldType.f32,
    diagonal_n: FieldType.f32,
    diagonal_t1: FieldType.f32,
    diagonal_t2: FieldType.f32,
    restitution: FieldType.f32,
    /** A folga efetiva: a real com penetração (negativa); no contato previsto, a do fim do substep. */
    gap: FieldType.f32,
    weight: FieldType.f32,
    _pad0: FieldType.f32,
    rolling: FieldType.vec3f,
    _pad1: FieldType.f32,
});

/** Entrada da tabela de warm start (chave por CAS + multiplicadores). */
export const RBWarmEntrySchema = new StructSchema('RBWarmEntry', {
    key: FieldType.atomicU32,
    lambda_n: FieldType.f32,
    lambda_tx: FieldType.f32,
    lambda_ty: FieldType.f32,
});

/** Somas do solve Jacobi por corpo (ponto fixo). */
export const RBBodyDeltaSchema = new StructSchema('RBBodyDelta', {
    dv_x: FieldType.atomicI32,
    dv_y: FieldType.atomicI32,
    dv_z: FieldType.atomicI32,
    _pad0: FieldType.i32,
    dw_x: FieldType.atomicI32,
    dw_y: FieldType.atomicI32,
    dw_z: FieldType.atomicI32,
    _pad1: FieldType.i32,
});

/** Correção posicional acumulada por corpo (ponto fixo) e número de contatos. */
export const RBBodyCorrectionSchema = new StructSchema('RBBodyCorrection', {
    c_x: FieldType.atomicI32,
    c_y: FieldType.atomicI32,
    c_z: FieldType.atomicI32,
    contacts: FieldType.atomicI32,
});

/** Nó da grade do MPM: massa e momento em ponto fixo (somas atômicas), velocidade resolvida. */
export const MPMGridNodeSchema = new StructSchema('MPMGridNode', {
    mass_i32: FieldType.atomicI32,
    mom_x_i32: FieldType.atomicI32,
    mom_y_i32: FieldType.atomicI32,
    mom_z_i32: FieldType.atomicI32,
    vel: FieldType.vec3f,
    _pad: FieldType.f32,
});
