// portado de legacy/elements/physics/gpu/wgsl/kernels/pbf_velocity_update.wgsl.ts

@compute @workgroup_size(WORKGROUP_SIZE)
fn pbf_velocity_update_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    // Na ordem por célula: o posto `t` (a lista e a contagem de vizinhos) e a partícula `i` dele.
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let i = neighbor_particle(t, pbf_params.particle_count);
    if (i == NONE) { return; }
    // O corpo que dorme (spec 045, T047): volta ao começo do substep (as correções da densidade não o movem), parado.
    // O corpo estático (spec 045, T049; a marca na linha dele) também fica parado, desde o primeiro quadro.
    if (body_sleeping(u32(particles[i].block.w)) || fluid_materials[u32(particles[i].block.w)].fixed != 0u) {
        // Tocado por um sólido que se move (C29; `pbf_collision`): fica onde a colisão o pôs, com a velocidade do
        // empurrão — a marca do sono a vê, e o corpo acorda no quadro seguinte.
        if (particles[i].wake != 0u && fluid_materials[u32(particles[i].block.w)].fixed == 0u) {
            let push = particles[i].pos.xyz - particles[i].posOld.xyz;
            particles[i].vel = vec4f(push / max(pbf_params.dt, 1e-6), particles[i].vel.w);
            return;
        }
        particles[i].pos = vec4f(particles[i].posOld.xyz, particles[i].pos.w);
        particles[i].vel = vec4f(0.0, 0.0, 0.0, particles[i].vel.w);
        return;
    }

    let dt      = pbf_params.dt;
    let inv_dt  = select(0.0, 1.0 / dt, dt > 0.00001);

    let pos_new = particles[i].pos.xyz;
    let pos_old = particles[i].posOld.xyz;

    var vel = (pos_new - pos_old) * inv_dt;
    // Gota solta (spec 034): a borda ancorada num sólido que a água molha (`fluid_wet_pinning`, o ancoramento da
    // superfície dele que a fronteira gravou em `curl.w`); com outra água por perto (vizinhas), volta à dinâmica do
    // volume.
    // A que o ancoramento não parou fica marcada em `curl.w` (`fluid_drop_state`): o campo dos fluidos a passa à película.
    if (fluid_loose_drop(neighbor_count[t], fluid_materials[fluid_material_index(particles[i].block)].wet_neighbors, particles[i].contact, pbf_params.support)) {
        let reach = 1.5 * pbf_params.collision_radius;
        vel = fluid_wet_pinning(vel, particles[i].contact, reach, particles[i].curl.w, dt);
        particles[i].curl.w = fluid_drop_state(
            vel, pbf_params.gravity, particles[i].contact, reach, particles[i].curl.w,
        );
    }
    particles[i].vel = vec4f(vel, 0.0);
}
