// As caixas das partículas de pares para o construtor da árvore de volumes (spec 047, T093; `gpu/shaders/lbvh.ts`): a
// caixa de cada partícula é a posição dela (vazia para a que não está no passo), e a caixa do conjunto.
// Requer: WORKGROUP_SIZE, ray_common, ray_build_reduce, build, ray_aabbs, pair_particles.

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_tree_boxes_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    var lo = vec3f(RAY_MISS);
    var hi = vec3f(-RAY_MISS);
    if (k < build.count) {
        let p = pair_particles[k];
        if (p.vel.w > 0.0) {
            lo = p.pos.xyz;
            hi = p.pos.xyz;
        }
        ray_aabbs[2u * k] = vec4f(lo, 0.0);
        ray_aabbs[2u * k + 1u] = vec4f(hi, 0.0);
    }
    ray_reduce_bounds(lid, lo, hi);
}
