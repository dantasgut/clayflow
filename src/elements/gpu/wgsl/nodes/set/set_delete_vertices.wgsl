// Nó `set.deleteGeometry` por ponto (spec 049): o vértice novo i é o vértice que ficou `delete_kept[i]`; o índice novo
// de cada um (+ 1) vai para `delete_remap`, e a origem para o mapa de origem.
// Requer: set_common, set_count, delete_params, mesh_vertices_in, mesh_vertices_out, delete_kept, delete_remap,
// set_write_point_origin.

@compute @workgroup_size(SCAN_GROUP)
fn delete_vertices_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(delete_params.vertices_slot, 0u)) { return; }
    let s = delete_kept[i];
    mesh_vertices_out[i] = mesh_vertices_in[s];
    delete_remap[s] = i + 1u;
    set_write_point_origin(i, SetOrigin(s, s, s, 0u, 1.0, 0.0, 0.0, 0.0));
}
