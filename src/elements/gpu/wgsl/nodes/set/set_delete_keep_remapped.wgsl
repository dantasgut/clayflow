// Nó `set.deleteGeometry` por ponto (spec 049), predicado da compactação estável dos triângulos: fica a face cujos três
// vértices ficaram (`delete_remap` guarda o índice novo + 1 de cada vértice; 0 = apagado).
// Requer: mesh_triangles_in, delete_remap.

fn compact_keep(i: u32) -> bool {
    let t = mesh_triangles_in[i];
    return delete_remap[t.a] != 0u && delete_remap[t.b] != 0u && delete_remap[t.c] != 0u;
}

fn compact_value(i: u32) -> u32 {
    return i;
}
