// As molas e as juntas entre corpos rígidos (P4), resolvidas em cada substep do `LCPFlow`, depois da gravidade: as
// molas uma invocação por mola (a força é explícita: os impulsos somam em ponto fixo); as juntas cor a cor, uma
// invocação por junta (duas juntas da mesma cor nunca tocam o mesmo corpo), as sem cor em sequência. Os laços têm
// orçamento (`RB_JOINT_BUDGET`).
//   - Mola: F = −k·(|d| − repouso)·d̂ − c·(v_rel·d̂)·d̂ nos pontos de fixação; o impulso F·dt do substep vai para a
//     velocidade e a velocidade angular dos dois corpos.
//   - Junta: a restrição de velocidade no ponto (v_B + ω_B × r_B − v_A − ω_A × r_A = −β·C/dt, com C o afastamento dos
//     dois pontos), resolvida pela massa efetiva 3 × 3 dos dois corpos; a dobradiça e a fixa somam a restrição angular
//     (a velocidade angular relativa, menos a componente no eixo na dobradiça, com a correção do desalinhamento); a
//     deslizante solta o ponto ao longo do eixo e trava a rotação. No eixo livre da dobradiça e da deslizante entram os
//     limites (fora deles, a velocidade que traz de volta) e o motor (a velocidade alvo, com a força máxima).
// O erro de posição é o da pose do momento (a posição anda a cada substep); o prazo da correção é o passo inteiro
// (`rb_params.dt_frame`): a correção se reparte pelos substeps.
// Requer: quat, linalg (mat3_inverse), position_block, pool_live, rb_params, bodies, e os pools de cada entrada (rb_springs, rb_spring_live;
// rb_joints, rb_joint_live).

/** Teto das molas ou das juntas percorridas por invocação e das passadas das juntas por substep. */
const RB_JOINT_BUDGET: u32 = 16384u;
const RB_JOINT_ITERATIONS: u32 = 8u;
/** A fração do erro de posição corrigida por passo (Baumgarte). */
const RB_JOINT_BIAS: f32 = 0.2;
const RB_JOINT_BALL: u32 = 0u;
const RB_JOINT_HINGE: u32 = 1u;
const RB_JOINT_FIXED: u32 = 2u;
const RB_JOINT_SLIDER: u32 = 3u;

/** O inverso do tensor de inércia do corpo `b` no mundo, aplicado a `v` (zero no corpo fixo). */
fn rb_inertia_apply(b: u32, v: vec3f) -> vec3f {
    let frame = rigid_inertia_frame(bodies[b].rot, bodies[b].inertia_axes.xyz);
    return rigid_inertia_apply(frame, bodies[b].I_inv.xyz, v);
}

/** O braço do ponto `anchor` (no espaço do corpo `b`) no mundo. */
fn rb_arm(b: u32, anchor: vec3f) -> vec3f {
    return quat_rotate_vec(bodies[b].rot, anchor);
}

/** A posição do corpo `b` a partir da do corpo `a` (exata entre blocos, spec 044). */
fn rb_offset(a: u32, b: u32) -> vec3f {
    return (bodies[b].pos.xyz - bodies[a].pos.xyz)
        + vec3f(bodies[b].block.xyz - bodies[a].block.xyz) * BLOCK_SIZE;
}

/** A velocidade do ponto de braço `r` do corpo `b`. */
fn rb_point_velocity(b: u32, r: vec3f) -> vec3f {
    return bodies[b].vel.xyz + cross(bodies[b].omega.xyz, r);
}

/** O impulso `p` no ponto de braço `r` do corpo `b` (acorda o corpo dinâmico). */
fn rb_apply_impulse(b: u32, r: vec3f, p: vec3f) {
    let w = bodies[b].pos.w;
    if (w == 0.0) { return; }
    bodies[b].vel = vec4f(bodies[b].vel.xyz + w * p, 0.0);
    bodies[b].omega = vec4f(bodies[b].omega.xyz + rb_inertia_apply(b, cross(r, p)), bodies[b].omega.w);
}

/** O impulso angular `l` no corpo `b`. */
fn rb_apply_angular(b: u32, l: vec3f) {
    if (bodies[b].pos.w == 0.0) { return; }
    bodies[b].vel = vec4f(bodies[b].vel.xyz, 0.0);
    bodies[b].omega = vec4f(bodies[b].omega.xyz + rb_inertia_apply(b, l), bodies[b].omega.w);
}
