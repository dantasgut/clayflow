// portado de legacy/elements/physics/gpu/wgsl/kernels/mpm_g2p.wgsl.ts

@compute @workgroup_size(WORKGROUP_SIZE)
fn mpm_g2p_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let p = gid.x;
    if (p >= mpm_params.particle_count || !pool_live(live[p >> 5u], p)) { return; }
    // O corpo estático (spec 045, T049; a marca na linha dele) fica parado, desde o primeiro quadro.
    if (mpm_materials[u32(particles[p].block.w)].fixed != 0u) {
        particles[p].vel = vec4f(0.0, 0.0, 0.0, particles[p].vel.w);
        return;
    }
    // O corpo que dorme (spec 045, T047): fica onde está (a massa dele segue na grade, como obstáculo).
    let sleeping = body_sleeping(u32(particles[p].block.w));

    let pos    = particles[p].pos.xyz;
    let inv_dx = mpm_params.inv_dx;
    let dt     = mpm_params.dt_sub;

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

    // ── Acumuladores ─────────────────────────────────────────────────────────
    var v_new = vec3f(0.0);
    // B_p = Σ w_ip × v_i ⊗ (x_i - x_p)  [soma de rank-1, 3×3]
    var B_col0 = vec3f(0.0);
    var B_col1 = vec3f(0.0);
    var B_col2 = vec3f(0.0);

    // ── Loop sobre os 27 nós vizinhos ─────────────────────────────────────────
    for (var a: u32 = 0u; a < 3u; a++) {
    for (var b: u32 = 0u; b < 3u; b++) {
    for (var c: u32 = 0u; c < 3u; c++) {
        let node_idx = mpm_node_index(base, a, b, c, gx, gy, gz);
        if (node_idx == NONE) { continue; }

        let w_ip = mpm_weight_3d(&w, a, b, c);

        // Velocidade do nó (escrita por grid_update)
        let v_i = grid[node_idx].vel;

        // Posição do nó em world space
        let ix = f32(base.x + i32(a));
        let iy = f32(base.y + i32(b));
        let iz = f32(base.z + i32(c));
        let node_world = vec3f(ix, iy, iz) * mpm_params.cell_size + mpm_params.grid_origin;
        let dpos = node_world - pos;

        // Interpola velocidade
        v_new += w_ip * v_i;

        // Acumula tensor de momentum afim B_p (outer product v_i ⊗ dpos)
        B_col0 += w_ip * v_i.x * dpos;   // coluna 0: v_i × dpos.x
        B_col1 += w_ip * v_i.y * dpos;   // coluna 1: v_i × dpos.y
        B_col2 += w_ip * v_i.z * dpos;   // coluna 2: v_i × dpos.z
    }}}

    // O corpo que dorme não se move; acorda por contato (T096): a grade em volta da partícula, que outro corpo moveu além
    // da velocidade de sono, passa a velocidade dela à partícula — a marca do sono a vê, e o corpo acorda no quadro
    // seguinte.
    if (sleeping) {
        // A gravidade do subpasso entra em todo nó com massa: o limiar fica acima do dobro dela.
        let floor_speed = 2.0 * length(mpm_params.gravity) * dt;
        let woken = dot(v_new, v_new) > max(MPM_WAKE_SPEED_SQ, floor_speed * floor_speed);
        particles[p].vel = vec4f(select(vec3f(0.0), v_new, woken), particles[p].vel.w);
        return;
    }

    // ── Campo afim C_p = D^{-1} × B_p ────────────────────────────────────────
    // Para B-spline quadrática: D = (1/4)×dx²×I → D_inv = 4/dx² = 4×inv_dx²
    let D_inv   = 4.0 * inv_dx * inv_dx;
    let C_col0  = D_inv * B_col0;
    let C_col1  = D_inv * B_col1;
    let C_col2  = D_inv * B_col2;

    // ── Avança posição ────────────────────────────────────────────────────────
    var new_pos = pos + dt * v_new;

    // Clamp para dentro da grade (segurança)
    let grid_min = mpm_params.grid_origin + vec3f(f32(MPM_BOUNDARY_G2P)) * mpm_params.cell_size;
    let grid_max = mpm_params.grid_origin
                 + vec3f(f32(mpm_params.grid_x) - f32(MPM_BOUNDARY_G2P),
                         f32(mpm_params.grid_y) - f32(MPM_BOUNDARY_G2P),
                         f32(mpm_params.grid_z) - f32(MPM_BOUNDARY_G2P))
                 * mpm_params.cell_size;
    new_pos = clamp(new_pos, grid_min, grid_max);

    // ── Atualiza gradiente de deformação F ────────────────────────────────────
    // F_new = (I + dt × C_p) × F_old
    let F_old = mat3_from_cols(
        particles[p].F_col0.xyz,
        particles[p].F_col1.xyz,
        particles[p].F_col2.xyz,
    );
    let C_mat = mat3_from_cols(C_col0, C_col1, C_col2);

    // I + dt × C_p
    let I_plus_dC = mat3_from_cols(
        vec3f(1.0 + dt * C_col0.x,       dt * C_col0.y,       dt * C_col0.z),
        vec3f(      dt * C_col1.x, 1.0 + dt * C_col1.y,       dt * C_col1.z),
        vec3f(      dt * C_col2.x,       dt * C_col2.y, 1.0 + dt * C_col2.z),
    );

    var F_new = mat3_mul(I_plus_dC, F_old);
    var J_new = mat3_det(F_new);
    var plastic_state = particles[p].F_col1.w;
    var dissipated = particles[p].F_col2.w;
    // A marca do escoamento (`C_col0.w`; o sono a lê): a deformação plástica cresceu mais que MPM_FLOW_RATE por segundo
    // neste subpasso — o grão que ainda cede devagar não deixa o corpo dormir.
    var flowing = 0.0;
    if (mpm_params.material_id == MPM_MATERIAL_FLUID) {
        // Fluido sem cisalhamento acumulado: F = J^{1/3} I.
        let c = pow(max(J_new, 1e-6), 1.0 / 3.0);
        F_new = mat3_from_cols(vec3f(c, 0.0, 0.0), vec3f(0.0, c, 0.0), vec3f(0.0, 0.0, c));
    } else {
        // O retorno ao limite de escoamento pela lei do material do corpo (spec 045, T081): F guarda só a parte elástica;
        // o estado plástico e a energia dissipada (por volume de repouso) seguem na partícula.
        let row = mpm_materials[u32(particles[p].block.w)];
        if (row.law != MPM_LAW_ELASTIC) {
            let r = mpm_plastic_return(
                F_new, row.law, row.mu, row.lambda, row.plastic_a, row.plastic_b, row.plastic_c, plastic_state,
            );
            F_new = r.f;
            J_new = mat3_det(F_new);
            flowing = select(0.0, 1.0, r.flow > MPM_FLOW_RATE * dt);
            plastic_state = r.state;
            dissipated += r.dissipated;
        }
    }

    // ── Escreve resultados ────────────────────────────────────────────────────
    particles[p].vel    = vec4f(v_new,    particles[p].vel.w);
    particles[p].pos    = vec4f(new_pos,  particles[p].pos.w);
    particles[p].F_col0 = vec4f(F_new[0], J_new);
    particles[p].F_col1 = vec4f(F_new[1], plastic_state);
    particles[p].F_col2 = vec4f(F_new[2], dissipated);
    particles[p].C_col0 = vec4f(C_col0, flowing);
    particles[p].C_col1 = vec4f(C_col1, 0.0);
    particles[p].C_col2 = vec4f(C_col2, 0.0);
}

const MPM_BOUNDARY_G2P: u32 = 3u;
/** O quadrado da velocidade da grade que acorda a partícula que dorme (m²/s²): 5 cm/s, o limiar do sono. */
const MPM_WAKE_SPEED_SQ: f32 = 0.0025;
/** A taxa de deformação plástica (1/s) acima da qual a partícula escoa para o sono. */
const MPM_FLOW_RATE: f32 = 0.5;
