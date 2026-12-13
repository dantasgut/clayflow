// Função da célula por espalhamento (spec 007, R9): a grade sem volume fixo. Itens `array<vec4f>` (centro em `xyz`;
// `w < 0` = fora da grade); com blocos (spec 044), dois `vec4f` por item: a parte local com o raio e o bloco.

fn grid_item_count() -> u32 {
    return grid.count;
}

fn grid_bucket(i: u32) -> u32 {
    let blocked = grid.blocked != 0u;
    let item = items[select(i, 2u * i, blocked)];
    if (item.w < 0.0) { return NONE; }
    var cell = sh_cell(item.xyz, grid.cell_size);
    if (blocked) { cell = sh_cell_block(item.xyz, bitcast<vec4i>(items[2u * i + 1u]).xyz, grid.cell_size); }
    return sh_hash(cell, grid.table_mask);
}

// Células que a ordenação visita: todas.
fn grid_sort_cells() -> u32 {
    return grid.table_mask + 1u;
}
