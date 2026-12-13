// A velocidade dos corpos resolvidos por posição (XPBD e FEM; a fase comum, spec 045, R4): a velocidade é o
// deslocamento do substep sobre a duração dele, com o amortecimento do material do corpo (por segundo), e a posição
// prevista vira a posição. Escrita contra o slot `bodies` e os parâmetros do passo (`position_step`).

@compute @workgroup_size(WORKGROUP_SIZE)
fn position_velocity_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let i = gid.x;
    if (i >= position_step.count || !pool_live(live[i >> 5u], i)) { return; }

    let inv_mass = particles[i].pos.w;
    if (inv_mass == 0.0) {
        // A partícula do corpo cinemático (spec 045, T049) anda até a predição; a fixa fica.
        if ((body_records[u32(particles[i].block.w)].flags & 2u) != 0u) {
            particles[i].pos = vec4f(particles[i].pred.xyz, 0.0);
        }
        return;
    }
    // O corpo que dorme (spec 045, T047): nada a fazer — as restrições e o contato não o movem, a predição é a posição e
    // a velocidade, zero (a predição a zerou).
    if (body_sleeping(u32(particles[i].block.w))) { return; }

    // v = (pred - pos) / dt  (derivada de posição via deslocamento real)
    let dt         = time_substep_dt(position_step.substeps);
    let inv_dt     = 1.0 / dt;
    // O amortecimento é do material do corpo da partícula (spec 045), por segundo.
    let damping    = material_of(body_of(particles[i].block)).linear_damping;
    let damp       = max(0.0, 1.0 - damping * dt);
    var vel        = (particles[i].pred.xyz - particles[i].pos.xyz) * inv_dt * damp;

    // A maior velocidade declarada no corpo (spec 045, T038; 0 sem limite): a colisão funda não lança a partícula. As
    // grampeadas aparecem na série de energia do corpo.
    // `vel.w` marca a partícula grampeada no passo (zerada no primeiro subpasso dele); a energia as conta.
    let limit = body_records[body_of(particles[i].block)].max_speed;
    let speed2 = dot(vel, vel);
    var clamped = select(particles[i].vel.w, 0.0, position_step.iteration % position_step.substeps == 0u);
    if (limit > 0.0 && speed2 > limit * limit) {
        vel = vel * (limit / sqrt(speed2));
        clamped = 1.0;
    }

    // Commit: posição prevista torna-se posição atual (replica SoftBodyPositionCommitStage)
    particles[i].vel = vec4f(vel, clamped);
    particles[i].pos = vec4f(particles[i].pred.xyz, particles[i].pos.w);  // preserva invMass em w
}
