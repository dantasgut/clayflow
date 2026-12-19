// Nó `set.deleteGeometry` por ponto (spec 049), predicado da compactação estável dos vértices: fica o vértice em que a
// regra `selection` não passa de 0,5 (avaliada com os atributos do vértice).
// Requer: mesh_vertices_in, set_load_point_attributes, delete_selection.

fn compact_keep(i: u32) -> bool {
    set_load_point_attributes(i);
    let m = mesh_vertices_in[i];
    return !(delete_selection(vec3f(m.px, m.py, m.pz), vec3f(m.nx, m.ny, m.nz), vec2f(m.u, m.v), i) > 0.5);
}

fn compact_value(i: u32) -> u32 {
    return i;
}
