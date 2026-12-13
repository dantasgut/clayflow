// A reação de quem toca os corpos rígidos (P7): no fim da física do quadro, cada corpo recebe a soma dos impulsos que
// os solvers de partículas lhe deram (`collider_react`, em ponto fixo no pool `RigidReaction`) — a velocidade linear
// pelo inverso da massa, a angular pelo inverso da inércia — e a soma volta a zero. O corpo que recebe impulso acorda.
// O acoplamento é explícito (as partículas viram o corpo com a velocidade de antes): com mais massa de partículas
// tocando o corpo de um lado do que a dele, a soma inteira o faria oscilar cada vez mais, e entra reduzida nesse eixo
// (M / massa que toca; a massa somada conta os dois lados do eixo — metade dela é a de um lado).
// Requer: struct RigidBody; quat; `reaction_bodies` (o pool do solver rígido), `reaction_sums` (o pool `RigidReaction`).

// As palavras por unidade e por corpo das somas: as mesmas de `contact_reaction.wgsl` (`CONTACT_REACTION_*`).
const RB_REACTION_SCALE: f32 = 65536.0;
const RB_REACTION_STRIDE: u32 = 12u;

fn rb_reaction_take(b: u32) -> vec4f {
    return vec4f(
        f32(atomicExchange(&reaction_sums[b], 0)),
        f32(atomicExchange(&reaction_sums[b + 1u], 0)),
        f32(atomicExchange(&reaction_sums[b + 2u], 0)),
        f32(atomicExchange(&reaction_sums[b + 3u], 0)),
    ) / RB_REACTION_SCALE;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_reaction_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let b = i * RB_REACTION_STRIDE;
    if (i >= arrayLength(&reaction_bodies) || b + RB_REACTION_STRIDE > arrayLength(&reaction_sums)) { return; }
    let linear = rb_reaction_take(b);
    let angular = rb_reaction_take(b + 4u);
    let touching = rb_reaction_take(b + 8u);
    let inv_mass = reaction_bodies[i].pos.w;
    if (inv_mass == 0.0) { return; }
    if (all(linear.xyz == vec3f(0.0)) && all(angular.xyz == vec3f(0.0))) { return; }
    let scale = min(vec3f(1.0), vec3f(1.0) / max(0.5 * touching.xyz * inv_mass, vec3f(1e-9)));
    let j = scale * linear.xyz;
    let t = min(scale.x, min(scale.y, scale.z)) * angular.xyz;
    let frame = rigid_inertia_frame(reaction_bodies[i].rot, reaction_bodies[i].inertia_axes.xyz);
    let dw = rigid_inertia_apply(frame, reaction_bodies[i].I_inv.xyz, t);
    // Acorda: a marca de sono (`vel.w`) e o tempo parado (`_rb_pad.x`) voltam a zero.
    reaction_bodies[i].vel = vec4f(reaction_bodies[i].vel.xyz + j * inv_mass, 0.0);
    reaction_bodies[i].omega = vec4f(reaction_bodies[i].omega.xyz + dw, reaction_bodies[i].omega.w);
    reaction_bodies[i]._rb_pad.x = 0.0;
}
