// Nó `set.deleteGeometry` por ponto (spec 049): o triângulo novo i é o que ficou `delete_kept[i]`, com os índices
// trocados pelos novos dos vértices (`delete_remap` − 1).
// Requer: set_common, set_count, delete_params, mesh_triangles_in, mesh_triangles_out, delete_kept, delete_remap,
// set_write_face_origin.

@compute @workgroup_size(SCAN_GROUP)
fn delete_triangles_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(delete_params.triangles_slot, 0u)) { return; }
    let s = delete_kept[i];
    let t = mesh_triangles_in[s];
    mesh_triangles_out[i] = MeshTriangle(delete_remap[t.a] - 1u, delete_remap[t.b] - 1u, delete_remap[t.c] - 1u);
    set_write_face_origin(i, SetOrigin(s, s, s, 0u, 1.0, 0.0, 0.0, 0.0));
}
