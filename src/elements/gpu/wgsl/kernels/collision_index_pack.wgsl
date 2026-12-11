// Requer: `collision_layout`; `collision_build`; `collision_cell_start`, `collision_cell_count`, `collision_cell_items`
// (a grade); `collision_index_out` (atômico).

// As células e os itens da grade (`SpatialHashGrid`) passam ao índice: quem colide liga um buffer só.
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_index_pack_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (t <= collision_build.table_mask) {
        atomicStore(&collision_index_out[collision_build.cells_base + 2u * t], collision_cell_start[t]);
        atomicStore(&collision_index_out[collision_build.cells_base + 2u * t + 1u], collision_cell_count[t]);
    }
    if (t < atomicLoad(&collision_index_out[COLLISION_HEAD_COUNT])) {
        atomicStore(&collision_index_out[collision_build.items_base + t], collision_cell_items[t]);
    }
}
