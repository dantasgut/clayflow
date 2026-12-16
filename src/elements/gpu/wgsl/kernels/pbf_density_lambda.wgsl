// portado de legacy/elements/physics/gpu/wgsl/kernels/pbf_density_lambda.wgsl.ts

@compute @workgroup_size(WORKGROUP_SIZE)
fn pbf_density_lambda_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    // Na ordem por célula: o posto `t` (a lista e a contagem de vizinhos) e a partícula `i` dele.
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let i = neighbor_particle(t, pbf_params.particle_count);
    if (i == NONE) { return; }

    let h        = pbf_params.h;
    // O material do corpo da partícula (spec 045): a massa, a densidade de repouso e o peso do inverso da massa.
    let mat_i    = fluid_material_index(particles[i].block);
    let rho0     = fluid_materials[mat_i].rest_density;
    let epsilon  = pbf_params.relaxation;
    let max_nb   = pbf_params.max_neighbors;
    let nb_count = neighbor_count[t];
    let xi       = particles[i].pos.xyz;

    // Densidade
    let mass     = fluid_materials[mat_i].mass;
    let m_rho0   = pbf_params.mass_over_density;   // m / ρ₀ = s³: o volume de repouso, o mesmo em todo material
    var rho = mass * W_poly6(0.0, h);  // auto-contribuição (r=0)
    // A densidade de número, δ = Σ W (Solenthaler e Pajarola 2008), e se algum vizinho é de outro material.
    var number = W_poly6(0.0, h);
    var mixed  = false;
    let several  = pbf_params.mixed_materials != 0u;
    let weight_i = fluid_materials[mat_i].weight;
    var sum_grad_sq = 0.0;
    var grad_i = vec3f(0.0);

    for (var k: u32 = 0u; k < nb_count && k < max_nb; k++) {
        let j   = neighbor_list[k * pbf_params.neighbor_stride + t];
        let xj  = particles[j].pos.xyz;
        let dv  = xi - xj;
        let r_sq = dot(dv, dv);
        let r    = sqrt(r_sq);

        let w_ij  = W_poly6(r_sq, h);
        // Com um material só na cena, a massa e o peso do vizinho são os da própria partícula: nada a ler.
        var mass_j   = mass;
        var weight_j = weight_i;
        if (several) {
            let mat_j = fluid_material_index(particles[j].block);
            mass_j   = fluid_materials[mat_j].mass;
            weight_j = fluid_materials[mat_j].weight;
            mixed    = mixed || fluid_material_differs(mat_j, mat_i);
        }
        rho    += mass_j * w_ij;
        number += w_ij;

        // ∇_{xi} C_i acumula; ∇_{xj} C_i = −gw → ‖−gw‖² = ‖gw‖², com o peso do inverso da massa de j (a restrição
        // move mais a partícula mais leve; com um material só o peso é 1).
        let gw = m_rho0 * grad_W_spiky(dv, r, h);
        grad_i      += gw;
        sum_grad_sq += weight_j * dot(gw, gw);   // contribuição de j (∇_{xj} C_i)
    }
    // Na interface entre materiais, ρ = m δ: a soma das massas dos vizinhos borraria a densidade através dela. A
    // restrição fica a do volume (ρ/ρ₀ = s³ Σ W), a mesma em todo material.
    if (mixed) { rho = mass * number; }
    // Fronteira sólida (Akinci et al. 2012; spec 034): o sólido conta como fluido em repouso no volume do núcleo dentro
    // dele (ρ₀ Σ B), e o gradiente desse volume entra no de i (o sólido não se move: só ∇_{xi} C_i).
    let boundary = pbf_boundary[i];
    rho += rho0 * boundary.w;
    grad_i -= boundary.xyz;

    // Contribuição de i (∇_{xi} C_i) — adicionada UMA vez fora do loop
    sum_grad_sq += weight_i * dot(grad_i, grad_i);

    // Restrição unilateral: só resiste a compressão (na superfície livre ρ < ρ₀ atrairia partículas e aglomeraria).
    let C = max(rho / rho0 - 1.0, 0.0);
    let lambda = -C / (sum_grad_sq + epsilon);

    // Escreve λ em pos.w
    particles[i].pos.w = lambda;
    // A pressão que o λ da iteração aplica (−λρ₀/dt²; ver `PBFSchema`), somada no subpasso: a do contato com os outros
    // solvers (C10).
    particles[i].pressure += -lambda * rho0 / (pbf_params.dt * pbf_params.dt);
}
