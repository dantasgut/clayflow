// O nível de cada retalho da malha adaptativa com a câmera ativa (spec 010; spec 042): a curvatura e o tamanho na
// imagem da câmera de `active_camera` — o estágio não passa o slot dela. Sem câmera na cena, a passada é a
// `surface_adapt_level_main` (só a curvatura).
// Requer: surface_adapt; active_camera.

@compute @workgroup_size(WORKGROUP_SIZE)
fn surface_adapt_camera_level_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let idx = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let count = adapt.patches_u * adapt.patches_v;
    if (idx >= count) { return; }
    var level = adapt.max_level;
    if (adapt.force_max == 0u) {
        level = adapt_level_of(adapt_camera_segments(idx, active_camera.slot), level);
    }
    adapt_patches[idx] = vec4u(level, 0u, 0u, 0u);
    atomicAdd(&adapt_hist[level], 1u);
}
