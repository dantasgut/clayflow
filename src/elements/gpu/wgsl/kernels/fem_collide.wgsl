// Colisão dos nós do FEM com os colliders (spec 010): a posição prevista sai de dentro de cada collider (plano, caixa,
// esfera, superfície) antes da atualização da velocidade. Só é despachado com colliders na cena (sem eles, a trajetória
// é a de antes, bit a bit).

@compute @workgroup_size(WORKGROUP_SIZE)
fn fem_collide_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    collider_time = time_substep(fem_params.iteration, fem_params.substeps);
    collider_back = time_step(time.steps) - collider_time;
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= fem_params.node_count || !pool_live(live[i >> 5u], i)) { return; }
    if (nodes[i].pos.w == 0.0) { return; }  // nó fixado
    var p = nodes[i].pred.xyz;
    var v = vec3f(0.0);
    // Com a reação nos corpos rígidos (P7): o nó chega com a velocidade das posições (a massa inversa em `pos.w`).
    let dt = max(time_substep_dt(fem_params.substeps), 1e-9);
    collider_set_push_out_coupled(
        &p, &v, fem_params.collision_radius, 0.0, (p - nodes[i].pos.xyz) / dt, 1.0, 0.0, 1.0 / nodes[i].pos.w,
        1.0 / f32(max(fem_params.substeps * time.steps, 1u)),
    );
    nodes[i].pred = vec4f(p, nodes[i].pred.w);
}
