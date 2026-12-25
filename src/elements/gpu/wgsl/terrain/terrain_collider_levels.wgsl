// Nó `terrain.collider` (spec 050): grava nos níveis de um colisor de superfície de níveis de altura o que o grafo do
// terreno calculou — a grade de cada nível (canto x, canto z, lado da célula, —) e, depois delas, as alturas (nível,
// linha, coluna). O estágio dos colisores leva esses níveis ao campo do colisor antes da física.
// Requer: set_common, terrain_levels, terrain_levels_out, cell_grid_in, cells_mesh_height.

// As alturas: uma invocação por amostra; o nível que não mudou fica como está. As primeiras invocações gravam também
// as grades.
@compute @workgroup_size(SCAN_GROUP)
fn terrain_levels_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    let levels = terrain_levels.levels;
    let per = terrain_levels.samples * terrain_levels.samples;
    if (i < levels) {
        let grid = cell_grid_in[i];
        terrain_levels_out[4u * i] = grid.origin_x;
        terrain_levels_out[4u * i + 1u] = grid.origin_z;
        terrain_levels_out[4u * i + 2u] = grid.cell;
        terrain_levels_out[4u * i + 3u] = 0.0;
    }
    if (i >= levels * per) { return; }
    if (cell_grid_in[i / per].fresh == 0u) { return; }
    terrain_levels_out[4u * levels + i] = cells_mesh_height(i);
}
