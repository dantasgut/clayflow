// portado de legacy/elements/physics/gpu/wgsl/kernels/pbf_collision.wgsl.ts
// Grupo 2: conjunto de colliders (`collider_set.wgsl`).

@compute @workgroup_size(WORKGROUP_SIZE)
fn pbf_collision_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Tempo da iteração: escolhe a cópia do passo nos colliders de superfície (spec 010).
    collider_time = time_substep(pbf_params.iteration, pbf_params.substeps);
    collider_back = time_step(time.steps) - collider_time;
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let i = gid.x;
    // A colisão olha a faixa do corpo, não a marca: ela acompanha a retirada pela posição (o campo dos fluidos ainda
    // devolve a gota retirada pela posição; spec 047, T011) — retira a estacionada e devolve à vida a que voltou.
    if (i >= pbf_params.particle_count || !pool_live(live[i >> 5u], i)) { return; }

    // A massa e a restituição do material do corpo da partícula (spec 045), que a predição deixou em `curl.xy`.
    let mass           = particles[i].curl.x;
    let restitution    = particles[i].curl.y;
    let bound_min      = particle_walls.low.xyz;
    let bound_max      = particle_walls.high.xyz;

    var pos = particles[i].pos.xyz;
    var vel = particles[i].vel.xyz;

    // ── Bounds AABB ───────────────────────────────────────────────────────────
    // Usa bound_min como piso e assume domínio simétrico em y (apenas piso)
    // A retirada segue retirada (também com as paredes: a gota que virou película, T066d).
    if (fluid_retired(pos)) {
        particle_retire(i);
        particles[i].pos = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].pos.w);
        particles[i].posOld = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].posOld.w);
        particles[i].vel = vec4f(0.0);
        return;
    }
    if (particle_walls.low.w != 0.0) {
        // Domínio aberto (spec 010): quem sai da caixa é retirado.
        if (fluid_outside(pos, bound_min, bound_max)) {
            particle_retire(i);
            particles[i].pos = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].pos.w);
            // A velocidade sai de (pos − posOld)/dt: a posição anterior vai junto, parada.
            particles[i].posOld = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].posOld.w);
            particles[i].vel = vec4f(0.0);
            return;
        }
    } else {
        // O chão e as quatro paredes do domínio (C30 da 045).
        fluid_walls_clamp(&pos, &vel, bound_min, bound_max, restitution);
    }

    if (particle_retired(i)) { particle_revive(i); }

    // ── Colliders (pools tipados; pose pelo corpo dono) ──────────────────────
    // Partícula como esfera de raio s/2 (ocupa o próprio espaçamento). Colisão contínua desde o início do passo
    // (`posOld`, a varredura comum, spec 046): a partícula rápida não atravessa um sólido fino.
    pos = collision_sweep(particles[i].posOld.xyz, pos, pbf_params.collision_radius);
    // A fração do quadro desta passada: a colisão roda a cada iteração do solver de cada substep de cada passo.
    let share = 1.0 / f32(max(pbf_params.substeps * pbf_params.solver_iters * time.steps, 1u));
    // Com a reação nos corpos rígidos (P7): a partícula chega com a velocidade das posições do substep; a colisão roda
    // a cada iteração do solver, e cada passada leva a sua parte da aproximação, no máximo o que ela empurrou para fora.
    let inv_dt = 1.0 / max(pbf_params.dt, 1e-9);
    let entered = pos;
    contact_push_out_coupled(
        &pos, &vel, pbf_params.collision_radius, restitution,
        fluid_materials[fluid_material_index(particles[i].block)].combine, (pos - particles[i].posOld.xyz) * inv_dt,
        f32(max(pbf_params.solver_iters, 1u)), inv_dt, mass, share,
    );

    // A pressão da fronteira sólida (`pbf_position_correct`: −λ·∇ do volume dentro do sólido) deslocou a partícula
    // nesta iteração: o corpo rígido mais próximo recebe o impulso oposto, m·Δx/dt (P7). O λ fica em `pos.w`.
    let boundary_push = -particles[i].pos.w * pbf_boundary[i].xyz;
    contact_react_pressure(pos, pbf_params.h, mass * boundary_push / max(pbf_params.dt, 1e-9));

    // Tocada por um sólido que se move (C29): a marca para a atualização da velocidade — no corpo que dorme, ela guarda
    // o empurrão, o movimento que a marca do sono vê.
    let touched = collider_set_nearest_body(pos, 1.5 * pbf_params.collision_radius).owner != COLLIDER_NO_OWNER;
    particles[i].wake = select(0u, 1u, touched);
    // A saída de dentro de um sólido parado não vira velocidade: a partícula que começou o subpasso já dentro dele
    // (nasceu ali — a água de partículas acionada enche a célula pelo chão das águas rasas, e o colisor do relevo, em
    // níveis, passa acima dele junto a um barranco —, ou o nível do colisor mudou debaixo dela com a vista) é posta
    // para fora, e a posição do começo do subpasso vai junto pelo que o empurrão passou do que ela mesma andou para
    // dentro. Sem isto, 2 m de empurrão num subpasso viravam 500 m/s: as folhas de água atiradas ao céu.
    let pushed = pos - entered;
    let far = length(pushed);
    if (!touched && far > 0.0) {
        let out = pushed / far;
        let came = max(-dot(entered - particles[i].posOld.xyz, out), 0.0);
        let excess = far - came - 0.1 * pbf_params.collision_radius;
        if (excess > 0.0) {
            particles[i].posOld = vec4f(particles[i].posOld.xyz + out * excess, particles[i].posOld.w);
        }
    }
    particles[i].pos = vec4f(pos, particles[i].pos.w);
    particles[i].vel = vec4f(vel, 0.0);
}
