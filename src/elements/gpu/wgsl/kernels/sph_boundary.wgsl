// Fronteira sólida do SPH (Akinci et al. 2012): por partícula, antes da densidade, o volume do núcleo dentro dos
// sólidos e o gradiente dele (`fluid_boundary`) — lidos pela densidade e pela pressão do mesmo passo —, e o
// sólido mais próximo no registro da partícula (`contact`, lido pelo campo dos fluidos), com o ancoramento da superfície
// física dele em `color.w` (T066d: lido na colisão; as forças e a integração o preservam).
// Grupo 2: conjunto de colliders (`collider_set.wgsl`, `collider_surface.wgsl`); o núcleo da fronteira é a spline cúbica
// (o padrão).

@compute @workgroup_size(WORKGROUP_SIZE)
fn sph_boundary_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    collider_time = time_substep(sph_params.iteration, sph_params.substeps);
    collider_back = time_step(time.steps) - collider_time;
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let i = gid.x;
    if (i >= sph_params.particle_count || !pool_live(live[i >> 5u], i)) { return; }
    let lo = fluid_walls_min(sph_params.bound_min, sph_params.open_bounds);
    let hi = fluid_walls_max(sph_params.bound_max, sph_params.open_bounds);
    let p = particles[i].pos.xyz;
    let b = fluid_boundary(p, sph_params.h, 2.0 * sph_params.h, lo, hi);
    sph_boundary[i] = b.term;
    particles[i].contact = b.nearest;
    // O ancoramento da superfície do sólido que a partícula toca (só ao alcance da fronteira).
    let surface = fluid_boundary_surface(p, 2.0 * sph_params.h, lo, hi);
    particles[i].color.w = fluid_materials[fluid_material_index(particles[i].block)].wet_pinning[surface / 4u][surface % 4u];
}
