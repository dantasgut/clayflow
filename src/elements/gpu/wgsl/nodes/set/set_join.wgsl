// Nó `set.joinGeometry` (spec 049): a malha `a` seguida da malha `b` — os vértices e os triângulos de `a` como estão,
// depois os de `b`, com os índices dos triângulos de `b` deslocados pela contagem de vértices de `a`. A origem de cada
// elemento (a entrada e o índice nela) vai para o mapa de origem.
// Requer: set_common, set_count, join, as duas malhas de entrada e a de saída, set_write_point_origin,
// set_write_face_origin.

@compute @workgroup_size(SCAN_GROUP)
fn join_vertices_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(join.vertices_slot, 0u)) { return; }
    let first = set_count_level(join.a_vertices_slot, 0u);
    if (i < first) {
        mesh_vertices_out[i] = mesh_vertices_in[i];
        set_write_point_origin(i, SetOrigin(i, i, i, 0u, 1.0, 0.0, 0.0, 0.0));
    } else {
        let s = i - first;
        mesh_vertices_out[i] = mesh_vertices_in_b[s];
        set_write_point_origin(i, SetOrigin(s, s, s, 1u, 1.0, 0.0, 0.0, 0.0));
    }
}

@compute @workgroup_size(SCAN_GROUP)
fn join_triangles_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(join.triangles_slot, 0u)) { return; }
    let first = set_count_level(join.a_triangles_slot, 0u);
    if (i < first) {
        mesh_triangles_out[i] = mesh_triangles_in[i];
        set_write_face_origin(i, SetOrigin(i, i, i, 0u, 1.0, 0.0, 0.0, 0.0));
    } else {
        let s = i - first;
        let shift = set_count_level(join.a_vertices_slot, 0u);
        let t = mesh_triangles_in_b[s];
        mesh_triangles_out[i] = MeshTriangle(t.a + shift, t.b + shift, t.c + shift);
        set_write_face_origin(i, SetOrigin(s, s, s, 1u, 1.0, 0.0, 0.0, 0.0));
    }
}
