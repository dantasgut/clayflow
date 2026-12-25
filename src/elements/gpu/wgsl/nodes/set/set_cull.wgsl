// Nó `set.cullTriangles` (spec 050): o triângulo com algum vértice selecionado (`cull_selection`, a entrada de ponto
// `selection`, fundida no kernel) sai da malha — os três índices dele passam a ser o mesmo vértice (área zero: não é
// desenhado nem acertado por raio). Os vértices e as contagens seguem iguais.
// Requer: set_common, set_count, cull_selection (pronto ou grafo), cull, mesh_vertices_in, mesh_triangles_in,
// mesh_triangles_out.

fn cull_vertex(v: u32) -> bool {
    let m = mesh_vertices_in[v];
    return cull_selection(vec3f(m.px, m.py, m.pz), vec3f(m.nx, m.ny, m.nz), vec2f(m.u, m.v)) > 0.5;
}

@compute @workgroup_size(SCAN_GROUP)
fn cull_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(cull.triangles_slot, 0u)) { return; }
    let t = mesh_triangles_in[i];
    if (cull_vertex(t.a) || cull_vertex(t.b) || cull_vertex(t.c)) {
        mesh_triangles_out[i] = MeshTriangle(t.a, t.a, t.a);
    } else {
        mesh_triangles_out[i] = t;
    }
}
