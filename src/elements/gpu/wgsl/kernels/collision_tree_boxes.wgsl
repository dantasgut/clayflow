// As caixas das formas para o construtor da árvore de volumes (spec 046, R4; `gpu/shaders/lbvh.ts`), no referencial
// das estruturas (`collision_pair_frame`), e a caixa do conjunto delas.
// Requer: `collision_pair`, `ray_common`, `ray_build_reduce`, `build`, `ray_aabbs`.

// A caixa de cada forma para o construtor (`ray_aabbs`; vazia para as sem caixa finita) e a caixa do conjunto.
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_tree_boxes_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    var lo = vec3f(RAY_MISS);
    var hi = vec3f(-RAY_MISS);
    if (k < collision_head(COLLISION_HEAD_COUNT)) {
        if (collision_shape_word(k, COLLISION_WORD_LEVEL) != NONE) {
            let frame = collision_pair_frame();
            let block = collision_shape_block(k);
            lo = relative_point(block, collision_shape_vec(k, COLLISION_WORD_MIN), frame, vec3f(0.0));
            hi = relative_point(block, collision_shape_vec(k, COLLISION_WORD_MAX), frame, vec3f(0.0));
        }
        ray_aabbs[2u * k] = vec4f(lo, 0.0);
        ray_aabbs[2u * k + 1u] = vec4f(hi, 0.0);
    }
    ray_reduce_bounds(lid, lo, hi);
}
