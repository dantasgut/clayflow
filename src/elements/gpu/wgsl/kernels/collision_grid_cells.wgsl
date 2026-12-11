// A função da célula da grade das formas (spec 046, R4), para a `SpatialHashGrid`: cada forma de caixa finita na célula
// do canto mínimo dela, no nível do seu tamanho (`collision_layout.wgsl`). Requer: `collision_index`, `grid`.

fn grid_item_count() -> u32 {
    return grid.count;
}

fn grid_bucket(i: u32) -> u32 {
    let level = collision_shape_word(i, COLLISION_WORD_LEVEL);
    if (level == NONE) { return NONE; }
    return collision_bucket(collision_shape_cell(i, level), level, grid.table_mask);
}

// Células que a ordenação visita: todas.
fn grid_sort_cells() -> u32 {
    return grid.table_mask + 1u;
}
