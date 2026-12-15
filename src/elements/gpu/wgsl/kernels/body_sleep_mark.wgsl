// A marca de movimento do sono (spec 045, T047), sobre as partículas de um pool: a partícula acima da velocidade de sono
// marca o corpo dela (o registro em `block.w`) como em movimento, e também a que ainda escoa sem essa velocidade
// (`sleep_particle_flowing`, montada por pool). Ver `body_sleep.wgsl`.
// Requer: WORKGROUP_SIZE, body_sleep_params, body_sleep_moving, pool_live, sleep_particles, sleep_live.


@compute @workgroup_size(WORKGROUP_SIZE)
fn body_sleep_mark_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= body_sleep_params.particles || !pool_live(sleep_live[i >> 5u], i)) { return; }
    let p = sleep_particles[i];
    // A partícula que escoa devagar também conta (`sleep_particle_flowing`, por pool: o grão que ainda cede).
    // O limiar mais a folga do pool (`allowance`): no MPM, a velocidade que a partícula parada carrega da gravidade de um
    // subpasso da grade (C29).
    let limit = BODY_SLEEP_SPEED + body_sleep_params.allowance;
    if (dot(p.vel.xyz, p.vel.xyz) > limit * limit || sleep_particle_flowing(p)) {
        atomicOr(&body_sleep_moving[u32(p.block.w)], 1u);
    }
}

