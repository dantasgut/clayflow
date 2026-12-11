// Grade de pontos (spec 046, R5): põe o índice de cada item na sua célula, a partir do início dela (cursores = soma de
// prefixos das contagens). A ordem dentro da célula é a de chegada (atômicos); `grid_sort` a fixa para quem precisa.

@compute @workgroup_size(WORKGROUP_SIZE)
fn grid_scatter_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= grid_item_count()) { return; }
    let bucket = grid_bucket(i);
    if (bucket == NONE) { return; }
    cell_items[atomicAdd(&cursors[bucket], 1u)] = i;
}
