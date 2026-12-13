import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

// Estado interno dos estágios de física em buffers de storage (spec 005, R5).

/**
 * A linha do solve de um contato do solver rígido (spec 046, R7, R10 e R13), montada uma vez por passo. De cada
 * contato: os dois corpos; o impulso normal acumulado e a massa efetiva na normal; a velocidade de aproximação de antes
 * do solve e o maior impulso normal do passo (para a restituição); a cor do par; e o ponto do contato preso a cada
 * corpo, no referencial dele (a separação de cada subpasso sai deles e da pose do momento; em B sem corpo, o ponto fixo
 * no bloco do corpo A). Do par (só na linha do primeiro contato do bloco): o atrito resolvido no centro do contato — os
 * impulsos nas duas tangentes e o de torção em volta da normal, as massas efetivas deles, o centro preso a cada corpo e
 * o raio do contato (o braço do atrito de torção) — e a resistência ao rolamento. A geometria do contato (normal,
 * feição, chave) é o registro `CollisionContact`, no mesmo índice.
 */
export const RBContactSchema = new StructSchema('RBContact', {
    rb_idx: FieldType.u32,
    rb_idx_b: FieldType.u32,
    lambda_n: FieldType.f32,
    mass_n: FieldType.f32,
    /** A velocidade relativa na normal antes do solve do passo (negativa: aproximando). */
    approach: FieldType.f32,
    /** O maior impulso normal acumulado no passo. */
    peak: FieldType.f32,
    restitution: FieldType.f32,
    /** A cor do par na ordem do solve (`rb_color.wgsl`); a de sobra segue por Jacobi. */
    color: FieldType.u32,
    anchor_a: FieldType.vec3f,
    friction: FieldType.f32,
    anchor_b: FieldType.vec3f,
    /** A resistência ao rolamento do par (m): o impulso angular fica abaixo dela vezes o impulso normal. */
    rolling_reach: FieldType.f32,
    /** Os impulsos de atrito do par: nas duas tangentes e o de torção. */
    lambda_t: FieldType.vec3f,
    /** O raio do contato (m): a distância média dos pontos ao centro. */
    patch_radius: FieldType.f32,
    /** As massas efetivas do atrito: nas duas tangentes e na torção. */
    mass_t: FieldType.vec3f,
    /** O atrito estático do par (o dinâmico é `friction`). */
    static_friction: FieldType.f32,
    patch_a: FieldType.vec3f,
    _pad1: FieldType.f32,
    patch_b: FieldType.vec3f,
    _pad2: FieldType.f32,
    rolling: FieldType.vec3f,
    _pad3: FieldType.f32,
});

/** Cores do solve dos contatos, no máximo (`RB_COLORS` de `rb_color_layout.wgsl`); a seguinte é a cor de sobra. */
export const RB_COLORS = 12;
/** Entradas de cada parte do estado das cores (`RB_COLOR_SLOTS`): as contagens, os cursores e os começos. */
export const RB_COLOR_SLOTS = 32;

/**
 * Os argumentos do despacho indireto do solver de corpos: uma entrada (x, y, z de grupos) por cor, a da cor de sobra e
 * a que percorre todos os contatos do passo (`all`).
 */
export const RBColorArgsSchema = new StructSchema(
    'RBColorArgs',
    Object.fromEntries([
        ...Array.from({ length: RB_COLORS + 1 }, (_, c) => [`color${c}`, FieldType.vec4u]),
        ['all', FieldType.vec4u],
    ] as [string, FieldType][]),
);

/**
 * Entrada da tabela de partida a quente: a identidade do contato (as duas formas e a feição) e os impulsos. A mistura
 * da identidade em 32 bits só endereça: duas identidades com a mesma mistura ocupam entradas diferentes, e a busca
 * confere a identidade inteira — a gravação nunca sobrescreve uma entrada, e o resultado não depende da ordem.
 */
export const RBWarmEntrySchema = new StructSchema('RBWarmEntry', {
    /** A mistura da identidade (0: vazia), para achar a entrada; a identidade inteira confere. */
    key: FieldType.atomicU32,
    /** A identidade do contato: as duas formas do par e a feição. */
    shape_a: FieldType.u32,
    shape_b: FieldType.u32,
    feature: FieldType.u32,
    lambda_n: FieldType.f32,
    lambda_tx: FieldType.f32,
    lambda_ty: FieldType.f32,
    _pad0: FieldType.f32,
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

/** Nó da grade do MPM: massa e momento em ponto fixo (somas atômicas), velocidade resolvida. */
export const MPMGridNodeSchema = new StructSchema('MPMGridNode', {
    mass_i32: FieldType.atomicI32,
    mom_x_i32: FieldType.atomicI32,
    mom_y_i32: FieldType.atomicI32,
    mom_z_i32: FieldType.atomicI32,
    vel: FieldType.vec3f,
    _pad: FieldType.f32,
});
