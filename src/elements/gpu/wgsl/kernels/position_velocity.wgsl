// A velocidade dos corpos resolvidos por posição (XPBD e FEM; a fase comum, spec 045, R4): a velocidade é o
// deslocamento do substep sobre a duração dele, com o amortecimento do material do corpo (por segundo), e a posição
// prevista vira a posição. Escrita contra o slot `bodies` e os parâmetros do passo (`position_step`).

const MAX_SPEED: f32 = 30.0;   // m/s — clamp contra explosão de velocidade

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
    if (inv_mass == 0.0) { return; }  // partícula fixada — ignora

    // v = (pred - pos) / dt  (derivada de posição via deslocamento real)
    let dt         = time_substep_dt(position_step.substeps);
    let inv_dt     = 1.0 / dt;
    // O amortecimento é do material do corpo da partícula (spec 045), por segundo.
    let damping    = material_of(body_of(particles[i].block)).linear_damping;
    let damp       = max(0.0, 1.0 - damping * dt);
    var vel        = (particles[i].pred.xyz - particles[i].pos.xyz) * inv_dt * damp;

    // Clamp de velocidade (replica SoftBodyVelocityUpdateStage — evita explosão por colisão profunda)
    let speed2 = dot(vel, vel);
    if (speed2 > MAX_SPEED * MAX_SPEED) {
        vel = vel * (MAX_SPEED / sqrt(speed2));
    }

    // Commit: posição prevista torna-se posição atual (replica SoftBodyPositionCommitStage)
    particles[i].vel = vec4f(vel, particles[i].vel.w);
    particles[i].pos = vec4f(particles[i].pred.xyz, particles[i].pos.w);  // preserva invMass em w
}
