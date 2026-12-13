// As caixas dos triângulos de um colisor de malha para o construtor da árvore de volumes (spec 046, T072;
// `surface_mesh_build.wgsl`), no espaço da malha, e a caixa do conjunto. `build.count`: os triângulos.
// Requer: `mesh_vertices`, `ray_common`, `ray_build_reduce`, `build`, `ray_aabbs`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_boxes_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    var lo = vec3f(RAY_MISS);
    var hi = vec3f(-RAY_MISS);
    if (t < build.count) {
        for (var k = 0u; k < 3u; k++) {
            let v = mesh_vertices[3u * t + k].position.xyz;
            lo = min(lo, v);
            hi = max(hi, v);
        }
        ray_aabbs[2u * t] = vec4f(lo, 0.0);
        ray_aabbs[2u * t + 1u] = vec4f(hi, 0.0);
    }
    ray_reduce_bounds(lid, lo, hi);
}
