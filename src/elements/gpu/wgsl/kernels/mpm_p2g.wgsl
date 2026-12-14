// portado de legacy/elements/physics/gpu/wgsl/kernels/mpm_p2g.wgsl.ts

@compute @workgroup_size(WORKGROUP_SIZE)
fn mpm_p2g_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let p = gid.x;
    if (p >= mpm_params.particle_count || !pool_live(live[p >> 5u], p)) { return; }

    let particle = particles[p];
    let pos      = particle.pos.xyz;
    let vel      = particle.vel.xyz;
    // A massa e as constantes da lei do material são do material do corpo da partícula (spec 045); o volume de repouso
    // (s³) é o mesmo em todo material.
    let material = mpm_materials[u32(particle.block.w)];
    let mass_p   = material.mass;
    let vol0_p   = mpm_params.particle_volume;
    let dt       = mpm_params.dt_sub;
    let inv_dx   = mpm_params.inv_dx;
    let fs       = mpm_params.fixed_scale;

    // ── Gradiente de deformação F ─────────────────────────────────────────────
    let F = mat3_from_cols(particle.F_col0.xyz, particle.F_col1.xyz, particle.F_col2.xyz);

    // ── Matriz afim C (APIC momentum matrix) ─────────────────────────────────
    let C = mat3_from_cols(particle.C_col0.xyz, particle.C_col1.xyz, particle.C_col2.xyz);

    // ── Modelo Neo-Hookean: calcula P × F^T ──────────────────────────────────
    // Tensão de Kirchhoff τ = P Fᵀ por material.
    var PFT: mat3x3f;
    if (mpm_params.material_id == MPM_MATERIAL_FLUID) {
        // Fluido fracamente compressível: p = K (1 − J), σ = −p I ⇒ τ = J σ = K J (J − 1) I.
        let J_f = mat3_det(F);
        let s_f = material.bulk_modulus * J_f * (J_f - 1.0);
        // Viscosidade newtoniana (spec 030): σ_visc = μ (∇v + ∇vᵀ), com ∇v ≈ C (matriz afim do APIC) ⇒ τ += J μ (C + Cᵀ).
        let mu_v = material.viscosity * J_f;
        let CT   = mat3_transpose(C);
        PFT = mat3_from_cols(
            vec3f(s_f, 0.0, 0.0) + mu_v * (C[0] + CT[0]),
            vec3f(0.0, s_f, 0.0) + mu_v * (C[1] + CT[1]),
            vec3f(0.0, 0.0, s_f) + mu_v * (C[2] + CT[2]),
        );
    } else if (material.law != MPM_LAW_ELASTIC) {
        // A lei plástica do material (spec 045, T081): Hencky em von Mises e Drucker-Prager, corotacional na neve, sobre
        // o gradiente elástico que o retorno do G2P deixou; o estado plástico (o endurecimento da neve) em `F_col1.w`.
        PFT = mpm_kirchhoff(F, material.law, material.mu, material.lambda, material.plastic_c, particle.F_col1.w);
    } else {
        // Neo-Hookean com μ/λ do material.
        let J         = mat3_det(F);
        let mu        = material.mu;
        let lam       = material.lambda;
        let F_inv     = mat3_inverse(F);
        let F_inv_T   = mat3_transpose(F_inv);
        let log_J     = log(max(J, 1e-6));
        // P = mu*(F - F_invT) + lambda*log(J)*F_invT
        let P_col0 = mu * (F[0] - F_inv_T[0]) + lam * log_J * F_inv_T[0];
        let P_col1 = mu * (F[1] - F_inv_T[1]) + lam * log_J * F_inv_T[1];
        let P_col2 = mu * (F[2] - F_inv_T[2]) + lam * log_J * F_inv_T[2];
        let P  = mat3_from_cols(P_col0, P_col1, P_col2);
        let FT = mat3_transpose(F);
        PFT = mat3_mul(P, FT);  // P × F^T, contribuição de força
    }

    // ── Pesos B-spline ────────────────────────────────────────────────────────
    // Coordenada de grade relativa à origem (o nó (i, j, k) está em origem + (i, j, k)·dx).
    let o    = (pos - mpm_params.grid_origin) * inv_dx;
    let base = vec3i(i32(floor(o.x - 0.5)), i32(floor(o.y - 0.5)), i32(floor(o.z - 0.5)));
    let fx   = o - vec3f(vec3i(base));

    var w:  array<vec3f, 3>;
    var dw: array<vec3f, 3>;
    mpm_compute_weights(fx, inv_dx, &w, &dw);

    let gx = mpm_params.grid_x;
    let gy = mpm_params.grid_y;
    let gz = mpm_params.grid_z;

    // ── Loop sobre os 27 nós vizinhos ─────────────────────────────────────────
    for (var a: u32 = 0u; a < 3u; a++) {
    for (var b: u32 = 0u; b < 3u; b++) {
    for (var c: u32 = 0u; c < 3u; c++) {
        let node_idx = mpm_node_index(base, a, b, c, gx, gy, gz);
        if (node_idx == NONE) { continue; }

        let w_ip   = mpm_weight_3d(&w, a, b, c);
        let grad_w = mpm_grad_3d(&w, &dw, a, b, c);

        // Posição do nó em world space
        let ix = f32(base.x + i32(a));
        let iy = f32(base.y + i32(b));
        let iz = f32(base.z + i32(c));
        let node_world = vec3f(ix, iy, iz) * mpm_params.cell_size + mpm_params.grid_origin;
        let dpos       = node_world - pos;

        // Contribuição de massa
        let dm = w_ip * mass_p;

        // Contribuição de momentum (APIC affine + stress force)
        let affine_vel = vel + C * dpos;  // v_p + C_p × (x_i - x_p)
        let dmom = w_ip * mass_p * affine_vel
                 + (-dt * vol0_p) * (PFT * grad_w);

        // Acumula atomicamente em ponto fixo, arredondando (spec 045, T084): truncar puxa cada parcela para o zero, e a
        // soma de 27 parcelas por nó em cada subpasso vira um freio da grade — com partículas leves, do tamanho da
        // gravidade.
        atomicAdd(&grid[node_idx].mass_i32,  i32(round(dm * fs)));
        // O atrito contra os sólidos é do sólido (o fluido não tem atrito de Coulomb: a viscosidade segura junto à parede).
        if (mpm_params.material_id != MPM_MATERIAL_FLUID) {
            atomicAdd(&grid[node_idx].friction_i32, i32(round(dm * material.friction * fs)));
        }
        atomicAdd(&grid[node_idx].mom_x_i32, i32(round(dmom.x * fs)));
        atomicAdd(&grid[node_idx].mom_y_i32, i32(round(dmom.y * fs)));
        atomicAdd(&grid[node_idx].mom_z_i32, i32(round(dmom.z * fs)));
    }}}
}
