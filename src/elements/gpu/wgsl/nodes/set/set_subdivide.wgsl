// Nó `set.subdivide` (spec 049): cada triângulo vira quatro, pelo ponto médio das arestas. Os vértices da entrada
// ficam nos mesmos índices; depois deles vem um vértice por aresta partilhada (`subdivide_list`, em ordem da aresta
// dona), no meio dos dois da aresta: a média das posições e das coordenadas de textura, e a soma normalizada das
// normais. O triângulo (a, b, c) com os meios m_ab, m_bc e m_ca vira (a, m_ab, m_ca), (m_ab, b, m_bc), (m_ca, m_bc, c)
// e (m_ab, m_bc, m_ca), no mesmo sentido.
// Requer: set_common, set_count, subdivide, subdivide_edge, a malha de entrada e a de saída, subdivide_list, subdivide_owner,
// subdivide_edge_vertex, set_write_point_origin, set_write_face_origin.

@compute @workgroup_size(SCAN_GROUP)
fn subdivide_vertices_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(subdivide.vertices_slot, 0u)) { return; }
    let first = set_count_level(subdivide.vertices_in_slot, 0u);
    if (i < first) {
        mesh_vertices_out[i] = mesh_vertices_in[i];
        set_write_point_origin(i, SetOrigin(i, i, i, 0u, 1.0, 0.0, 0.0, 0.0));
        return;
    }
    let e = subdivide_list[i - first];
    let ends = subdivide_edge(e);
    let a = mesh_vertices_in[ends.x];
    let b = mesh_vertices_in[ends.y];
    let p = 0.5 * (vec3f(a.px, a.py, a.pz) + vec3f(b.px, b.py, b.pz));
    var n = vec3f(a.nx, a.ny, a.nz) + vec3f(b.nx, b.ny, b.nz);
    let len = length(n);
    if (len > 0.0) { n = n / len; } else { n = vec3f(a.nx, a.ny, a.nz); }
    mesh_vertices_out[i] = MeshVertex(p.x, p.y, p.z, n.x, n.y, n.z, 0.5 * (a.u + b.u), 0.5 * (a.v + b.v));
    subdivide_edge_vertex[e] = i;
    set_write_point_origin(i, SetOrigin(ends.x, ends.y, ends.x, 0u, 0.5, 0.5, 0.0, 0.0));
}

@compute @workgroup_size(SCAN_GROUP)
fn subdivide_triangles_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(subdivide.triangles_slot, 0u)) { return; }
    let s = i / 4u;
    let t = mesh_triangles_in[s];
    let ab = subdivide_edge_vertex[subdivide_owner[3u * s]];
    let bc = subdivide_edge_vertex[subdivide_owner[3u * s + 1u]];
    let ca = subdivide_edge_vertex[subdivide_owner[3u * s + 2u]];
    var o = MeshTriangle(ab, bc, ca);
    let j = i % 4u;
    if (j == 0u) { o = MeshTriangle(t.a, ab, ca); }
    if (j == 1u) { o = MeshTriangle(ab, t.b, bc); }
    if (j == 2u) { o = MeshTriangle(ca, bc, t.c); }
    mesh_triangles_out[i] = o;
    set_write_face_origin(i, SetOrigin(s, s, s, 0u, 1.0, 0.0, 0.0, 0.0));
}
