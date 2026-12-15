// A retirada do MPM fluido no domínio aberto (spec 010; spec 047, C33), antes da colisão do substep: a partícula que o
// G2P grampeou na borda da grade grava a saída (a posição, a velocidade, o bloco e o passo global) e é retirada —
// estacionada muito abaixo da cena, parada (a colisão a vê fora da grade e a mantém assim, como antes).
// Requer: structs MPMSimParams, MPMParticle; fluid_bounds; fluid_exit; particle_life (`particle_retire`); pool_live;
// stepClock; MPM_BOUNDARY_CELLS; recursos `mpm_params`, `particles`, `live`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn mpm_exit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let p = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (p >= mpm_params.particle_count || !pool_live(live[p >> 5u], p) || mpm_params.open_bounds == 0u) { return; }
    let pos = particles[p].pos.xyz;
    if (fluid_retired(pos)) { return; }
    let lo = mpm_params.grid_origin + vec3f(f32(MPM_BOUNDARY_CELLS)) * mpm_params.cell_size;
    let hi = mpm_params.grid_origin
        + (vec3f(f32(mpm_params.grid_x), f32(mpm_params.grid_y), f32(mpm_params.grid_z)) - f32(MPM_BOUNDARY_CELLS))
        * mpm_params.cell_size;
    let eps = 1e-4 * mpm_params.cell_size;
    if (!fluid_outside(pos, lo + vec3f(eps), hi - vec3f(eps))) { return; }
    let step = time.stepCount + mpm_params.iteration / max(mpm_params.substep_count, 1u);
    fluid_record_exit(p, pos, particles[p].vel.xyz, particles[p].block, step);
    particle_retire(p);
    particles[p].pos = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[p].pos.w);
    particles[p].vel = vec4f(0.0, 0.0, 0.0, particles[p].vel.w);
}
