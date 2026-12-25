// Requer: WORKGROUP_SIZE, water_coupling; coupling_cells.

@compute @workgroup_size(WORKGROUP_SIZE)
fn coupling_clear_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (i >= coupling_cell_count()) { return; }
    atomicStore(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_COUNT], 0);
    atomicStore(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_STIR], 0);
    atomicStore(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_TOP], -2147483647);
}
