// Salvaguarda das partículas MPM contra penetração em colliders (spec 005, R18), depois do G2P. A fronteira é imposta
// na grade (`mpm_grid_update`, faixa de meia célula no sólido fixo); aqui só a partícula que ainda assim ficou dentro de um collider
// volta à superfície (raio 0 — projetar com raio maior moveria partículas sem atualizar o J e compactaria o fluido).

// Células de borda da grade em que o G2P grampeia as partículas (as mesmas do `mpm_g2p`).
const MPM_RETIRE_CELLS: u32 = 3u;
// Conjunto de colliders: módulo `collider_set` (recursos `collider_*` declarados).

@compute @workgroup_size(WORKGROUP_SIZE)
fn mpm_particle_collision_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Tempo da iteração: escolhe a cópia do passo nos colliders de superfície (spec 010).
    collider_time = time_substep(mpm_params.iteration, mpm_params.substep_count);
    collider_back = time_step(time.steps) - collider_time;
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let p = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // A colisão olha a faixa do corpo, não a marca: ela retira pela posição e devolve à vida a que voltou (spec 047).
    if (p >= mpm_params.particle_count || !pool_live(live[p >> 5u], p)) { return; }

    var pos = particles[p].pos.xyz;
    // Domínio aberto (spec 010): a partícula que o G2P grampeou na borda da grade (por baixo ou pelos lados) — e a já
    // retirada, que volta grampeada — é retirada: parada muito abaixo da cena, fora da grade.
    if (mpm_params.open_bounds != 0u) {
        let lo = mpm_params.grid_origin + vec3f(f32(MPM_RETIRE_CELLS)) * mpm_params.cell_size;
        let hi = mpm_params.grid_origin
            + (vec3f(f32(mpm_params.grid_x), f32(mpm_params.grid_y), f32(mpm_params.grid_z)) - f32(MPM_RETIRE_CELLS))
            * mpm_params.cell_size;
        let eps = 1e-4 * mpm_params.cell_size;
        if (fluid_outside(pos, lo + vec3f(eps), hi - vec3f(eps))) {
            particle_retire(p);
            particles[p].pos = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[p].pos.w);
            particles[p].vel = vec4f(0.0, 0.0, 0.0, particles[p].vel.w);
            return;
        }
    }
    if (particle_retired(p)) { particle_revive(p); }
    var vel = particles[p].vel.xyz;
    // Colisão contínua desde o começo do substep (o G2P andou `vel · dt`; a varredura comum, spec 046): o empurrão
    // daqui é de um ponto (raio 0), então qualquer passo pode atravessar um sólido fino — a medida é zero.
    pos = collision_sweep(pos - vel * mpm_params.dt_sub, pos, 0.0);
    // Contato inelástico: a componente normal entrante é removida (a grade já resolveu o rebote).
    // Com a reação nos corpos rígidos (P7): a partícula chega com a velocidade dela.
    contact_push_out_coupled(
        &pos, &vel, 0.0, 0.0, mpm_materials[u32(particles[p].block.w)].combine, vel, 1.0, 0.0,
        mpm_materials[u32(particles[p].block.w)].mass,
        1.0 / f32(max(mpm_params.substep_count * time.steps, 1u)),
    );
    particles[p].pos = vec4f(pos, particles[p].pos.w);
    particles[p].vel = vec4f(vel, particles[p].vel.w);
}
