// Nó `set.cells` (spec 050): o campo em grade vazio — largura × altura células de valor zero — e o registro da grade
// (o lado da célula e o canto de menor x e z, em bloco inteiro e parte local). Uma invocação por célula; a primeira
// também grava a grade.
// Requer: set_common, cells_params, set_cells_out, cell_grid_out.

@compute @workgroup_size(SCAN_GROUP)
fn cells_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i == 0u) {
        cell_grid_out[0] = CellGrid(
            cells_params.width, cells_params.height, cells_params.cell, 0u,
            cells_params.origin_x, cells_params.origin_z, cells_params.block_x, cells_params.block_z,
        );
    }
    if (i < cells_params.width * cells_params.height) { set_cells_out[i] = SetCell(0.0); }
}
