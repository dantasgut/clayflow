// A predição dos corpos resolvidos por posição (XPBD e FEM; a fase comum, spec 045, R4): a gravidade e os campos na
// velocidade, e a posição prevista. Escrita contra o slot `bodies` (o pool de partículas ou de nós, de mesmo layout) e os
// parâmetros do passo (`position_step`, uma região por iteração).
// Campos de força (spec 009): `field_accel` lê os registros do ponto `field` (recursos declarados do módulo).

@compute @workgroup_size(WORKGROUP_SIZE)
fn position_predict_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let i = gid.x;
    if (i >= position_step.count || !pool_live(live[i >> 5u], i)) { return; }

    let inv_mass = particles[i].pos.w;
    // O corpo que dorme (spec 045, T047) não avança e não regrava nada: a predição já é a posição desde o fim do último
    // subpasso acordado, e a velocidade só é zerada uma vez.
    if (inv_mass != 0.0 && body_sleeping(u32(particles[i].block.w))) {
        if (any(particles[i].vel.xyz != vec3f(0.0))) { particles[i].vel = vec4f(0.0); }
        return;
    }
    if (inv_mass == 0.0) {
        // Partícula fixa: a predição é a própria posição (as restrições leem `pred`).
        particles[i].pred = vec4f(particles[i].pos.xyz, particles[i].pred.w);
        return;
    }

    // 1. Integra gravidade → velocidade (a conta de antes, intacta) e os campos, num termo à parte só quando não são
    // zero — sem campos, a mesma trajetória bit a bit (spec 009).
    let dt = time_substep_dt(position_step.substeps);
    var vel = particles[i].vel.xyz + position_step.gravity * dt;
    let body = FieldBody(inv_mass, position_step.field_density, 0.0, 0.0);
    // Os campos de força no mundo (spec 044): a posição absoluta pela âncora do domínio.
    let field = field_accel(WorldPoint(position_step.anchor.xyz, particles[i].pos.xyz), particles[i].vel.xyz, time_substep(position_step.iteration, position_step.substeps), body);
    if (any(field != vec3f(0.0))) { vel += field * dt; }

    // 2. Predição de posição (replica SoftBodyPredictStage)
    let pred = particles[i].pos.xyz + vel * dt;

    particles[i].vel  = vec4f(vel,  particles[i].vel.w);
    particles[i].pred = vec4f(pred, particles[i].pred.w);
}
