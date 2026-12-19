// Nó `set.deleteGeometry` por face (spec 049): o triângulo novo i é o que ficou `delete_kept[i]`, como estava (os
// vértices são os da entrada).
// Requer: set_common, set_count, delete_params, mesh_triangles_in, mesh_triangles_out, delete_kept,
// set_write_face_origin.

@compute @workgroup_size(SCAN_GROUP)
fn delete_faces_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(delete_params.triangles_slot, 0u)) { return; }
    let s = delete_kept[i];
    mesh_triangles_out[i] = mesh_triangles_in[s];
    set_write_face_origin(i, SetOrigin(s, s, s, 0u, 1.0, 0.0, 0.0, 0.0));
}
