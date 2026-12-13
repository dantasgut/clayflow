// Grade de pontos (spec 046, R5): conta os itens de cada célula. A função da célula vem do módulo de células
// (`grid_item_count`, `grid_bucket`): o espalhamento (`grid_cells_hash`) ou a tabela periódica (`grid_cells_table`).
// Item fora da grade (`grid_bucket` = NONE) não entra.

@compute @workgroup_size(WORKGROUP_SIZE)
fn grid_count_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= grid_item_count()) { return; }
    let bucket = grid_bucket(i);
    if (bucket == NONE) { return; }
    atomicAdd(&counts[bucket], 1u);
}
