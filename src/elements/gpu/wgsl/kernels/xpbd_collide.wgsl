// Colisão das partículas do XPBD com os colliders (spec 010): a posição prevista sai de dentro de cada collider (plano,
// caixa, esfera, superfície) antes da atualização da velocidade — a velocidade vem do deslocamento corrigido. Só é
// despachado com colliders na cena (sem eles, a trajetória é a de antes, bit a bit).

@compute @workgroup_size(WORKGROUP_SIZE)
fn xpbd_collide_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    collider_time = time_substep(params.iteration, params.substeps);
    collider_back = time_step(time.steps) - collider_time;
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= params.particle_count || !pool_live(live[i >> 5u], i)) { return; }
    if (particles[i].pos.w == 0.0) { return; }  // partícula fixada
    var p = particles[i].pred.xyz;
    var v = vec3f(0.0);
    // Com a reação nos corpos rígidos (P7): a partícula chega com a velocidade das posições (a massa inversa em `pos.w`).
    let dt = max(time_substep_dt(params.substeps), 1e-9);
    collider_set_push_out_coupled(
        &p, &v, params.particle_radius, 0.0, (p - particles[i].pos.xyz) / dt, 1.0, 0.0, 1.0 / particles[i].pos.w,
        1.0 / f32(max(params.substeps * time.steps, 1u)),
    );
    particles[i].pred = vec4f(p, particles[i].pred.w);
}
