// Fronteira sólida do PBF (Akinci et al. 2012; spec 034): por partícula, a cada iteração do solver e antes da
// densidade, o volume do núcleo poly6 dentro dos sólidos e o gradiente dele (`fluid_boundary`) — lidos pela restrição
// de densidade e pela correção da mesma iteração —, e o sólido mais próximo no registro da partícula (`contact`, lido
// pelo campo dos fluidos e pelo ancoramento da gota solta), com o ancoramento da superfície física dele em `curl.w`
// (T066d: lido na atualização da velocidade; a vorticidade o zera depois).
// Grupo 2: conjunto de colliders (`collider_set.wgsl`, `collider_surface.wgsl`); o núcleo da fronteira é o poly6
// (`FLUID_BOUNDARY_KERNEL` = 1).

@compute @workgroup_size(WORKGROUP_SIZE)
fn pbf_boundary_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    collider_time = time_substep(pbf_params.iteration, pbf_params.substeps);
    collider_back = time_step(time.steps) - collider_time;
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let i = gid.x;
    if (i >= pbf_params.particle_count || !pool_live(live[i >> 5u], i)) { return; }
    let lo = fluid_walls_min(particle_walls.low.xyz, u32(particle_walls.low.w));
    let hi = fluid_walls_max(particle_walls.high.xyz, u32(particle_walls.low.w));
    let p = particles[i].pos.xyz;
    let b = fluid_boundary(p, pbf_params.h, pbf_params.h, lo, hi);
    pbf_boundary[i] = b.term;
    particles[i].contact = b.nearest;
    // O ancoramento da superfície do sólido que a partícula toca (só ao alcance da fronteira).
    let surface = fluid_boundary_surface(p, 2.0 * pbf_params.h, lo, hi);
    particles[i].curl.w = fluid_materials[fluid_material_index(particles[i].block)].wet_pinning[surface / 4u][surface % 4u];
}
