// A retirada do SPH no domínio aberto (spec 010; spec 047, C33), antes da colisão do substep: a partícula que saiu da
// caixa grava a saída (a posição, a velocidade, o bloco e o passo global) e é retirada — estacionada muito abaixo da
// cena, parada (a colisão a vê estacionada e a mantém assim, como antes).
// Requer: structs SPHSimParams, SPHParticle; fluid_bounds; fluid_exit; particle_life (`particle_retire`); pool_live;
// stepClock; recursos `sph_params`, `particles`, `live`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn sph_exit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= sph_params.particle_count || !pool_live(live[i >> 5u], i) || sph_params.open_bounds == 0u) { return; }
    let pos = particles[i].pos.xyz;
    if (fluid_retired(pos) || !fluid_outside(pos, sph_params.bound_min, sph_params.bound_max)) { return; }
    let step = time.stepCount + sph_params.iteration / max(sph_params.substeps, 1u);
    fluid_record_exit(i, pos, particles[i].vel.xyz, particles[i].block, step);
    particle_retire(i);
    particles[i].pos = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].pos.w);
    particles[i].vel = vec4f(0.0, 0.0, 0.0, particles[i].vel.w);
}
