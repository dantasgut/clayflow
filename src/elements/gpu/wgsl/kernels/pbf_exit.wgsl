// A retirada do PBF no domínio aberto (spec 010; spec 047, C33), antes da colisão de cada iteração do solver: a
// partícula que saiu da caixa grava a saída (a posição, a velocidade das posições do substep, o bloco e o passo global)
// e é retirada — estacionada muito abaixo da cena, com a posição anterior junto, parada (a colisão a vê estacionada e a
// mantém assim, como antes).
// Requer: structs PBFSimParams, PBFParticle; fluid_bounds; fluid_exit; particle_life (`particle_retire`); pool_live;
// stepClock; recursos `pbf_params`, `particles`, `live`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn pbf_exit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= pbf_params.particle_count || !pool_live(live[i >> 5u], i) || particle_walls.low.w == 0.0) { return; }
    let pos = particles[i].pos.xyz;
    if (fluid_retired(pos) || !fluid_outside(pos, particle_walls.low.xyz, particle_walls.high.xyz)) { return; }
    let vel = (pos - particles[i].posOld.xyz) / pbf_params.dt;
    let step = time.stepCount + pbf_params.iteration / max(pbf_params.substeps, 1u);
    fluid_record_exit(i, pos, vel, particles[i].block, step);
    particle_retire(i);
    particles[i].pos = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].pos.w);
    particles[i].posOld = vec4f(pos.x, FLUID_RETIRED_Y, pos.z, particles[i].posOld.w);
    particles[i].vel = vec4f(0.0);
}
