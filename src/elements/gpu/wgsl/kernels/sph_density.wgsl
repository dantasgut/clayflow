// portado de legacy/elements/physics/gpu/wgsl/kernels/sph_density.wgsl.ts

@compute @workgroup_size(WORKGROUP_SIZE)
fn sph_density_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    // Na ordem por célula: o posto `t` (a lista e a contagem de vizinhos) e a partícula `i` dele.
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let i = neighbor_particle(t, sph_params.particle_count);
    if (i == NONE) { return; }

    let h      = sph_params.h;
    // O material do corpo da partícula (spec 045): a massa e a densidade de repouso são dele.
    let mat_i  = fluid_material_index(particles[i].block);
    let mass   = fluid_materials[mat_i].mass;
    let max_nb = sph_params.max_neighbors;
    let nb_n   = neighbor_count[t];
    let xi     = particles[i].pos.xyz;

    // Auto-contribuição
    var rho = mass * W_cubic(0.0, h);
    // A densidade de número, δ = Σ W (Solenthaler e Pajarola 2008), e se algum vizinho é de outro material.
    var number = W_cubic(0.0, h);
    var mixed  = false;
    let several = sph_params.mixed_materials != 0u;

    for (var k: u32 = 0u; k < nb_n && k < max_nb; k++) {
        let j  = neighbor_list[k * sph_params.neighbor_stride + t];
        let xj = particles[j].pos.xyz;
        let r  = length(xi - xj);
        let w  = W_cubic(r, h);
        // Com um material só na cena, a massa do vizinho é a da própria partícula: nada a ler.
        var mass_j = mass;
        if (several) {
            let mat_j = fluid_material_index(particles[j].block);
            mass_j = fluid_materials[mat_j].mass;
            mixed  = mixed || fluid_material_differs(mat_j, mat_i);
        }
        rho    += mass_j * w;
        number += w;
    }

    // Na interface entre materiais, ρ = m δ: a soma das massas dos vizinhos borraria a densidade através dela (o
    // fluido leve ao lado do pesado ficaria comprimido sem estar). Longe da interface as duas contas são a mesma.
    if (mixed) { rho = mass * number; }

    // Fronteira sólida (Akinci et al. 2012): o sólido conta como fluido em repouso no volume do núcleo dentro dele.
    rho += fluid_materials[mat_i].rest_density * sph_boundary[i].w;

    particles[i].pos.w = rho;
}
