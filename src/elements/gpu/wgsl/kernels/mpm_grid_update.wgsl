// portado de legacy/elements/physics/gpu/wgsl/kernels/mpm_grid_update.wgsl.ts
// Campos de força (spec 009): `field_accel_ready` (recurso `field_builtin_records` do ponto `field` e os pools das
// formas das funções).
// Conjunto de colliders: módulo `collider_set` (recursos `collider_*` declarados).
// A borda da grade: as células `MPM_BOUNDARY_CELLS` (comuns ao G2P e à retirada).

@compute @workgroup_size(WORKGROUP_SIZE)
fn mpm_grid_update_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Tempo da iteração: escolhe a cópia do passo nos colliders de superfície (spec 010).
    collider_time = time_substep(mpm_params.iteration, mpm_params.substep_count);
    collider_back = time_step(time.steps) - collider_time;
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let idx = gid.x;
    let total = mpm_params.grid_x * mpm_params.grid_y * mpm_params.grid_z;
    if (idx >= total) { return; }

    let mass_raw = atomicLoad(&grid[idx].mass_i32);
    if (mass_raw == 0) { return; }  // nó vazio — sem partículas contribuíram

    let fs    = mpm_params.fixed_scale;
    let m_i   = f32(mass_raw) / fs;
    if (m_i < 1e-8) { return; }

    let mom_x = f32(atomicLoad(&grid[idx].mom_x_i32)) / fs;
    let mom_y = f32(atomicLoad(&grid[idx].mom_y_i32)) / fs;
    let mom_z = f32(atomicLoad(&grid[idx].mom_z_i32)) / fs;

    // Normaliza momentum → velocidade
    var v_i = vec3f(mom_x, mom_y, mom_z) / m_i;

    // Aplica gravidade
    v_i += mpm_params.gravity * mpm_params.dt_sub;

    // Campos (spec 009) na posição do nó: termo à parte, só quando não são zero — sem campos, bit a bit.
    let field_node = vec3f(
        f32(idx % mpm_params.grid_x),
        f32((idx / mpm_params.grid_x) % mpm_params.grid_y),
        f32(idx / (mpm_params.grid_x * mpm_params.grid_y)),
    ) * mpm_params.cell_size + mpm_params.grid_origin;
    let field_body = FieldBody(1.0 / m_i, mpm_params.field_density, 0.0, 0.0);
    // Os campos de força no mundo (spec 044): a posição absoluta pela âncora do domínio.
    let field = field_accel(WorldPoint(mpm_params.anchor.xyz, field_node), v_i, time_substep(mpm_params.iteration, mpm_params.substep_count), field_body);
    if (any(field != vec3f(0.0))) { v_i += field * mpm_params.dt_sub; }

    // ── Coordenadas do nó na grade ────────────────────────────────────────────
    let gx = mpm_params.grid_x;
    let gy = mpm_params.grid_y;
    let ix = u32(idx % gx);
    let iz = u32(idx / (gx * gy));
    let iy = u32((idx / gx) % gy);

    // ── Condições de contorno (slip-wall); domínio aberto: sem paredes (spec 010) ───────────────────────────────
    if (mpm_params.open_bounds == 0u) {
        if (ix < MPM_BOUNDARY_CELLS && v_i.x < 0.0) { v_i.x = 0.0; }
        if (iy < MPM_BOUNDARY_CELLS && v_i.y < 0.0) { v_i.y = 0.0; }
        if (iz < MPM_BOUNDARY_CELLS && v_i.z < 0.0) { v_i.z = 0.0; }
        if (ix > gx - MPM_BOUNDARY_CELLS - 1u && v_i.x > 0.0) { v_i.x = 0.0; }
        if (iy > gy - MPM_BOUNDARY_CELLS - 1u && v_i.y > 0.0) { v_i.y = 0.0; }
        if (iz > mpm_params.grid_z - MPM_BOUNDARY_CELLS - 1u && v_i.z > 0.0) { v_i.z = 0.0; }
    }

    // ── Colliders (pools tipados; pose pelo corpo dono) ──────────────────────
    let node_world = vec3f(f32(ix), f32(iy), f32(iz)) * mpm_params.cell_size + mpm_params.grid_origin;
    // A faixa (`contact_constrain_coupled`, C14): meia célula e o nó de dentro parado no sólido fixo, um quarto de célula
    // no corpo que se move; a placa fina contra o que vem rápido é segurada pela varredura da partícula.
    // Com a reação nos corpos rígidos (P7): o nó devolve ao corpo o impulso da velocidade que perdeu.
    // O atrito do nó: a média do das partículas que caem nele, pesada pela massa (spec 045, T037).
    let friction = f32(atomicLoad(&grid[idx].friction_i32)) / fs / m_i;
    contact_constrain_set_coupled(
        node_world, &v_i, mpm_params.cell_size, m_i,
        1.0 / f32(max(mpm_params.substep_count * time.steps, 1u)), friction,
    );

    // Escreve velocidade normalizada para G2P
    grid[idx].vel = v_i;
}
