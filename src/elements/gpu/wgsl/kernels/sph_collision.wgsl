// portado de legacy/elements/physics/gpu/wgsl/kernels/sph_collision.wgsl.ts
// Grupo 2: conjunto de colliders (`collider_set.wgsl`).

@compute @workgroup_size(WORKGROUP_SIZE)
fn sph_collision_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Tempo da iteração: escolhe a cópia do passo nos colliders de superfície (spec 010).
    collider_time = time_substep(sph_params.iteration, sph_params.substeps);
    collider_back = time_step(time.steps) - collider_time;
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    // Na ordem por célula: o posto `t` (a lista e a contagem de vizinhos) e a partícula `i` dele.
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // A colisão olha a faixa do corpo, não a marca: ela acompanha a retirada pela posição (o campo dos fluidos ainda
    // devolve a gota retirada pela posição; spec 047, T011) — retira a estacionada e devolve à vida a que voltou.
    if (i >= sph_params.particle_count || !pool_live(live[i >> 5u], i)) { return; }
    // A superfície do líquido do corpo da partícula (spec 045, T009).
    let mat = fluid_material_index(particles[i].block);

    // A massa e a restituição do material do corpo da partícula (spec 045).
    let mass           = fluid_materials[mat].mass;
    let restitution    = fluid_materials[mat].restitution;
    let bound_min      = sph_params.bound_min;

    var pos = particles[i].pos.xyz;
    var vel = particles[i].vel.xyz;
    // O começo do trajeto do substep (a integração andou `vel · dt`), para a colisão contínua.
    let start = pos - vel * sph_params.dt;
    // O coeficiente da pressão da fronteira sólida deste substep (`sph_forces`), lido e devolvido a zero: o registro
    // da partícula sai do passo como sempre saiu.
    let boundary_coef = particles[i].boundary;
    particles[i].force = vec3f(0.0);
    particles[i].boundary = 0.0;

    // ── Adesão às fronteiras (spec 030): só com adesão > 0, antes do empurrão para fora. Com tensão superficial, só o
    // arrasto tangencial: a molhagem da borda resolvida vem do ângulo de contato e a força normal fica com a não
    // resolvida, no passe das forças (T066e) ─────────────────────────────────────────────────────────────────────────
    if (fluid_materials[mat].adhesion_tangential > 0.0) {
        let normal_accel = select(fluid_materials[mat].adhesion_accel, 0.0, fluid_materials[mat].surface_tension > 0.0);
        fluid_adhesion(
            pos, &vel, sph_params.support, normal_accel, fluid_materials[mat].adhesion_tangential,
            sph_params.dt, fluid_walls_min(bound_min, sph_params.open_bounds),
            fluid_walls_max(sph_params.bound_max, sph_params.open_bounds),
        );
    }

    // ── Bounds AABB (piso + laterais); domínio aberto: quem sai da caixa é retirado (spec 010) ───────────────────
    // A retirada segue retirada (também com as paredes: a gota que virou película, T066d).
    if (fluid_retired(pos)) {
        particle_retire(i);
        particles[i].pos = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].pos.w);
        particles[i].vel = vec4f(0.0, 0.0, 0.0, particles[i].vel.w);
        return;
    }
    if (sph_params.open_bounds != 0u) {
        if (fluid_outside(pos, bound_min, sph_params.bound_max)) {
            particle_retire(i);
            particles[i].pos = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].pos.w);
            particles[i].vel = vec4f(0.0, 0.0, 0.0, particles[i].vel.w);
            return;
        }
    } else {
        // O chão e as quatro paredes do domínio (C30 da 045).
        fluid_walls_clamp(&pos, &vel, bound_min, sph_params.bound_max, restitution);
    }

    if (particle_retired(i)) { particle_revive(i); }

    // ── Colliders (pools tipados; pose pelo corpo dono) ──────────────────────
    // Partícula como esfera de raio s/2 (ocupa o próprio espaçamento).
    // Colisão contínua (a varredura comum, spec 046): a partícula rápida não atravessa um sólido fino.
    pos = collision_sweep(start, pos, sph_params.collision_radius);
    // Com a reação nos corpos rígidos (P7): a partícula chega com a velocidade dela.
    contact_push_out_coupled(
        &pos, &vel, sph_params.collision_radius, restitution, fluid_materials[mat].combine, vel, 1.0, 0.0, mass,
        1.0 / f32(max(sph_params.substeps * time.steps, 1u)),
    );

    // ── Gota solta (spec 034): a borda ancorada num sólido que a água molha (`fluid_wet_pinning`); com outra água por
    // perto (vizinhas), volta à dinâmica do volume. O contato é o sólido mais próximo do início do passo.
    // A pressão da fronteira sólida (`sph_forces`: o coeficiente lido de `boundary`) empurrou a partícula para fora do
    // sólido neste substep: o corpo rígido mais próximo recebe o impulso oposto (P7).
    let boundary_accel = boundary_coef * sph_boundary[i].xyz;
    contact_react_pressure(pos, sph_params.support, mass * sph_params.dt * boundary_accel);

    particles[i].pos = vec4f(pos, particles[i].pos.w);
    particles[i].vel = vec4f(vel, particles[i].vel.w);
}

// O ancoramento da gota solta (T066d), depois da colisão: passada à parte (a colisão com a reação nos corpos rígidos
// já usa todas as ligações de storage do estágio).
@compute @workgroup_size(WORKGROUP_SIZE)
fn sph_wet_pinning_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let i = neighbor_particle(t, sph_params.particle_count);
    if (i == NONE) { return; }
    if (fluid_retired(particles[i].pos.xyz)) { return; }
    let mat = fluid_material_index(particles[i].block);
    var vel = particles[i].vel.xyz;
    if (fluid_loose_drop(neighbor_count[t], fluid_materials[mat].wet_neighbors, particles[i].contact, sph_params.support)) {
        // O ancoramento da superfície do sólido do contato, que a fronteira gravou em `color.w` (T066d).
        let reach = 1.5 * sph_params.collision_radius;
        vel = fluid_wet_pinning(vel, particles[i].contact, reach, particles[i].color.w, sph_params.dt);
        // A que o ancoramento não parou fica marcada (`fluid_drop_state`): o campo dos fluidos a passa à película.
        particles[i].color.w = fluid_drop_state(
            vel, sph_params.gravity, particles[i].contact, reach, particles[i].color.w,
        );
    }
    particles[i].vel = vec4f(vel, particles[i].vel.w);
}
