// Nó `set.meshToPoints` por vértice (spec 049): o ponto i é o vértice i (posição e normal).
// Requer: set_common, set_count, mesh_to_points, mesh_vertices_in, set_points_out.

@compute @workgroup_size(SCAN_GROUP)
fn mesh_to_points_vertices_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(mesh_to_points.elements_slot, 0u)) { return; }
    let m = mesh_vertices_in[i];
    set_points_out[i] = SetPoint(m.px, m.py, m.pz, m.nx, m.ny, m.nz);
}
