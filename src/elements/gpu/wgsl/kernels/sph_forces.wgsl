// portado de legacy/elements/physics/gpu/wgsl/kernels/sph_forces.wgsl.ts
// Campos de força (spec 009): os campos prontos (pool `FieldBuiltinRecord`) e as funções `field` (pool da forma de cada
// uma, spec 031), ligados pela C2 (ponto `field`).

@compute @workgroup_size(WORKGROUP_SIZE)
fn sph_forces_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    // Na ordem por célula: o posto `t` (a lista e a contagem de vizinhos) e a partícula `i` dele.
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let i = neighbor_particle(t, sph_params.particle_count);
    if (i == NONE) { return; }

    let h      = sph_params.h;
    // O material do corpo da partícula (spec 045): a massa, a densidade de repouso e a viscosidade são dele.
    let mat_i  = fluid_material_index(particles[i].block);
    let mu     = fluid_materials[mat_i].viscosity;
    let xsph_c = sph_params.xsph_c;
    let mass   = fluid_materials[mat_i].mass;
    let rho0   = fluid_materials[mat_i].rest_density;
    let several = sph_params.mixed_materials != 0u;
    let max_nb = sph_params.max_neighbors;
    let nb_n   = neighbor_count[t];
    let g      = sph_params.gravity;

    let xi   = particles[i].pos.xyz;
    let vi   = particles[i].vel.xyz;
    let rho_i = particles[i].pos.w;
    let p_i   = particles[i].vel.w;

    var f_press  = vec3f(0.0);
    var f_visc   = vec3f(0.0);
    var xsph_acc = vec3f(0.0);
    // Tensão superficial contínua (spec 034, T066e): só com σ > 0 — com zero, nada é lido nem somado.
    let sigma   = fluid_materials[mat_i].surface_tension;
    let surface = sigma > 0.0;
    var csf     = vec2f(0.0);
    var a_coh   = vec3f(0.0);
    var a_curv  = vec3f(0.0);
    var n_i     = vec4f(0.0);
    var grad_i  = vec3f(0.0);
    if (surface) {
        grad_i = sph_normal[i].xyz - sph_boundary[i].xyz;
        n_i = csf_normal(sph_normal[i].xyz, sph_boundary[i].xyz, h);
    }

    for (var k: u32 = 0u; k < nb_n && k < max_nb; k++) {
        let j    = neighbor_list[k * sph_params.neighbor_stride + t];
        let xj   = particles[j].pos.xyz;
        let vj   = particles[j].vel.xyz;
        let rho_j = particles[j].pos.w;
        let p_j   = particles[j].vel.w;

        let r_vec = xi - xj;
        let r     = length(r_vec);
        if (r < 0.0001) { continue; }

        let gw = grad_W_cubic(r_vec, r, h);

        // Com um material só na cena, o vizinho é do mesmo material: nada a ler.
        var mat_j  = mat_i;
        var mass_j = mass;
        var other  = false;
        if (several) {
            mat_j  = fluid_material_index(particles[j].block);
            mass_j = fluid_materials[mat_j].mass;
            other  = fluid_material_differs(mat_j, mat_i);
        }

        // Pressão simétrica
        var term_p = 0.0f;
        if (rho_i > 0.001 && rho_j > 0.001) {
            term_p = p_i / (rho_i * rho_i) + p_j / (rho_j * rho_j);
        }
        if (!other) {
            f_press -= mass_j * term_p * gw;
        } else if (rho_i > 0.001 && rho_j > 0.001) {
            // Entre materiais, pela densidade de número δ = ρ/m (Solenthaler e Pajarola 2008): a força do par é
            // −(p_i/δ_i² + p_j/δ_j²) ∇W, a mesma nos dois (o momento se conserva), e a aceleração a divide pela massa
            // de cada um. Com massas iguais é a conta de cima.
            let delta_i = rho_i / mass;
            let delta_j = rho_j / mass_j;
            f_press -= (p_i / (delta_i * delta_i) + p_j / (delta_j * delta_j)) / mass * gw;
        }

        // Viscosidade dinâmica (Müller 2003): ∇²W_visc sempre positivo. Entre materiais, a média harmônica das duas.
        let vij = vj - vi;
        let lap = laplacian_W_visc(r, h);
        var mu_ij = mu;
        if (other) {
            let mu_j = fluid_materials[mat_j].viscosity;
            mu_ij = 2.0 * mu * mu_j / max(mu + mu_j, 1e-12);
        }
        if (rho_j > 0.001) {
            f_visc += mu_ij * (mass_j / rho_j) * vij * lap;
        }

        // XSPH
        let w = W_cubic(r, h);
        if (rho_j > 0.001) {
            xsph_acc += (mass_j / rho_j) * vij * w;
        }

        if (surface) {
            let grad_j = sph_normal[j].xyz - sph_boundary[j].xyz;
            if (n_i.w > 0.0) {
                csf += csf_divergence_pair(n_i, csf_normal(sph_normal[j].xyz, sph_boundary[j].xyz, h), gw, r);
            }
            a_coh += akinci_cohesion_accel(
                r_vec, r, sph_params.support, fluid_materials[mat_i].cohesion_gamma, mass, rho0, rho_i, rho_j,
            );
            a_curv += akinci_curvature_accel(
                grad_i, grad_j, sph_params.support, fluid_materials[mat_i].cohesion_gamma, rho0, rho_i, rho_j,
            );
        }
    }

    // Aceleração total = g + pressão + viscosidade. A pressão já sai como aceleração (termo simétrico Σ m(p/ρ²)); a
    // viscosidade de Müller é força por volume (μ Σ m v_ij/ρ_j ∇²W) e precisa de ÷ρ_i — sem ela a viscosidade
    // efetiva era ρ₀ (~1000) vezes a do material e a água se comportava como mel (spec 017).
    var visc_acc = vec3f(0.0);
    if (rho_i > 0.001) { visc_acc = f_visc / rho_i; }
    // Pressão da fronteira sólida (Akinci et al. 2012): a pressão da própria partícula empurra para fora do sólido.
    // O coeficiente fica em `boundary`: a colisão devolve essa força ao corpo rígido dono do sólido (P7).
    var boundary_coef = 0.0;
    if (rho_i > 0.001) {
        boundary_coef = rho0 * (p_i / (rho_i * rho_i));
        f_press += boundary_coef * sph_boundary[i].xyz;
    }
    var accel = g + f_press + visc_acc;
    if (surface) {
        // A parede como vizinha com a normal de Young (Breinlinger et al. 2013), e os regimes da tensão.
        let volume  = mass / rho0;
        let contact = particles[i].contact;
        if (contact.w < 2.0 * h) {
            csf += csf_wall_pair(
                n_i, contact, cubic_half_space(contact.w, h), csf_wall_support(contact.w, h, false),
                fluid_materials[mat_i].wet_cos, volume,
            );
        }
        accel += fluid_surface_accel(
            n_i, csf, a_coh, a_curv, contact, volume, sigma, h, sph_params.support, h, fluid_materials[mat_i].adhesion_accel,
        );
    }
    // Campos (spec 009): termo à parte, só quando não são zero — sem campos, a mesma trajetória bit a bit.
    let body = FieldBody(fluid_materials[mat_i].inv_mass, rho0, mass / rho0, 0.0);
    // Os campos de força no mundo (spec 044): a posição absoluta pela âncora do domínio.
    let field = field_accel(WorldPoint(sph_params.anchor.xyz, xi), vi, time_substep(sph_params.iteration, sph_params.substeps), body);
    if (any(field != vec3f(0.0))) { accel += field; }

    particles[i].force = accel;
    particles[i].boundary = boundary_coef;
    // `color.w`: o ancoramento da gota solta que a fronteira gravou (T066d), preservado.
    particles[i].color = vec4f(xsph_c * xsph_acc, particles[i].color.w);
}
