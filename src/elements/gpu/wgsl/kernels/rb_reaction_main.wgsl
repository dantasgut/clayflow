// A reação de quem toca os corpos rígidos (P7): no fim da física do quadro, cada corpo recebe a soma dos impulsos que
// os solvers de partículas lhe deram (`collider_react`, em ponto fixo no pool `RigidReaction`) — a velocidade linear
// pelo inverso da massa, a angular pelo inverso da inércia — e a soma volta a zero. O corpo que recebe impulso acorda.
// O acoplamento é explícito (as partículas viram o corpo com a velocidade de antes): com mais massa de partículas
// tocando o corpo de um lado do que a dele, a soma inteira o faria oscilar cada vez mais. Nesse eixo a massa que toca
// entra como massa adicionada (a do fluido que acelera com o corpo; metade da somada, que conta os dois lados do eixo):
// todo o impulso do quadro — o do solver rígido (a gravidade, os contatos) e o das partículas — se divide pela massa
// do corpo mais ela (C9). Parado, os impulsos se anulam e o equilíbrio é o de Arquimedes; dividir só o das partículas
// fazia o fluido empurrar mais para segurar o peso, e o corpo leve boiava alto.
// O impulso do solver rígido no quadro é a mudança da velocidade desde o fim do quadro anterior, que este estágio
// guarda em `start` (os bits da velocidade e, em `w`, o quadro seguinte: só vale nele).
// Requer: struct RigidBody; quat; REACTION_SCALE, REACTION_STRIDE; `time`; `reaction_bodies` (o pool do solver rígido),
// `reaction_sums` (o pool `RigidReaction`).


fn rb_reaction_take(b: u32) -> vec4f {
    return vec4f(
        f32(atomicExchange(&reaction_sums[b], 0)),
        f32(atomicExchange(&reaction_sums[b + 1u], 0)),
        f32(atomicExchange(&reaction_sums[b + 2u], 0)),
        f32(atomicExchange(&reaction_sums[b + 3u], 0)),
    ) / REACTION_SCALE;
}

// A velocidade com que o corpo saiu deste estágio, para o quadro seguinte.
fn rb_reaction_keep(b: u32, v: vec3f) {
    atomicStore(&reaction_sums[b + 12u], bitcast<i32>(v.x));
    atomicStore(&reaction_sums[b + 13u], bitcast<i32>(v.y));
    atomicStore(&reaction_sums[b + 14u], bitcast<i32>(v.z));
    atomicStore(&reaction_sums[b + 15u], bitcast<i32>(time.frame + 1u));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_reaction_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let b = i * REACTION_STRIDE;
    if (i >= arrayLength(&reaction_bodies) || b + REACTION_STRIDE > arrayLength(&reaction_sums)) { return; }
    let linear = rb_reaction_take(b);
    let angular = rb_reaction_take(b + 4u);
    let touching = rb_reaction_take(b + 8u);
    let inv_mass = reaction_bodies[i].pos.w;
    if (inv_mass == 0.0) { return; }
    let v = reaction_bodies[i].vel.xyz;
    if (all(linear.xyz == vec3f(0.0)) && all(angular.xyz == vec3f(0.0))) {
        rb_reaction_keep(b, v);
        return;
    }
    let mass = 1.0 / inv_mass;
    // A massa que o impulso move, por eixo: a do corpo, ou a adicionada quando a que toca um lado passa dela.
    let moved = max(vec3f(mass), 0.5 * touching.xyz);
    // O impulso do solver rígido no quadro, só com a velocidade de saída do quadro anterior (o corpo que acaba de
    // entrar, ou o quadro depois de um sem física: zero — a reação se divide sozinha, como antes).
    var rigid = vec3f(0.0);
    if (u32(atomicLoad(&reaction_sums[b + 15u])) == time.frame) {
        let start = vec3f(
            bitcast<f32>(atomicLoad(&reaction_sums[b + 12u])),
            bitcast<f32>(atomicLoad(&reaction_sums[b + 13u])),
            bitcast<f32>(atomicLoad(&reaction_sums[b + 14u])),
        );
        rigid = mass * (v - start);
    }
    // Com a massa do corpo, `v + J/M`: a conta de sempre. Com a adicionada, o impulso do quadro inteiro sobre ela.
    let dv = (rigid + linear.xyz) / moved - rigid * inv_mass;
    let scale = vec3f(mass) / moved;
    let t = min(scale.x, min(scale.y, scale.z)) * angular.xyz;
    let frame = rigid_inertia_frame(reaction_bodies[i].rot, reaction_bodies[i].inertia_axes.xyz);
    let dw = rigid_inertia_apply(frame, reaction_bodies[i].I_inv.xyz, t);
    // Acorda: a marca de sono (`vel.w`) e o tempo parado (`_rb_pad.x`) voltam a zero.
    reaction_bodies[i].vel = vec4f(v + dv, 0.0);
    reaction_bodies[i].omega = vec4f(reaction_bodies[i].omega.xyz + dw, reaction_bodies[i].omega.w);
    reaction_bodies[i]._rb_pad.x = 0.0;
    rb_reaction_keep(b, v + dv);
}
