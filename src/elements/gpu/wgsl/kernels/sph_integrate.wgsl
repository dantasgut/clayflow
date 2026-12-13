// portado de legacy/elements/physics/gpu/wgsl/kernels/sph_integrate.wgsl.ts

@compute @workgroup_size(WORKGROUP_SIZE)
fn sph_integrate_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let i = gid.x;
    if (i >= sph_params.particle_count || !pool_live(live[i >> 5u], i)) { return; }

    let dt = sph_params.dt;

    var vel = particles[i].vel.xyz;
    let acc = particles[i].force.xyz;
    let xsph = particles[i].color.xyz;

    vel += dt * acc + xsph;
    var pos = particles[i].pos.xyz + dt * vel;
    // O corpo que dorme (spec 045, T047): fica onde está, parado.
    // O corpo estático (spec 045, T049; a marca na linha dele) também fica parado, desde o primeiro quadro.
    if (body_sleeping(u32(particles[i].block.w)) || fluid_materials[u32(particles[i].block.w)].fixed != 0u) {
        vel = vec3f(0.0);
        pos = particles[i].pos.xyz;
    }

    particles[i].vel = vec4f(vel, particles[i].vel.w);
    particles[i].pos = vec4f(pos, particles[i].pos.w);

    // A força acumulada já foi usada. No lugar dela vão, para a colisão ler e devolver a zero, a massa e a restituição
    // do material do corpo da partícula (spec 045): a colisão já usa todas as ligações que o adaptador mínimo permite.
    // `force.w`: o coeficiente da pressão da fronteira sólida deste substep, que a colisão lê (P7).
    let mat = fluid_material_index(particles[i].block);
    particles[i].force = vec4f(
        fluid_materials[mat].mass, fluid_materials[mat].restitution, 0.0, particles[i].force.w,
    );
    particles[i].color = vec4f(0.0, 0.0, 0.0, particles[i].color.w);
}
