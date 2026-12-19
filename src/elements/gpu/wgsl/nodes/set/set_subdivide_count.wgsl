// Nó `set.subdivide` (spec 049): as contagens. Antes da compactação das arestas: 3 arestas por triângulo (o registro
// próprio que a compactação lê) e 4 triângulos novos por triângulo. Depois dela: os vértices da entrada mais um por
// aresta partilhada.
// Requer: subdivide, set_counts (leitura e escrita), subdivide_records, set_accepted.

@compute @workgroup_size(1)
fn subdivide_edges_count_main() {
    let triangles = set_counts[subdivide.triangles_in_slot].count;
    subdivide_records[0].count = 3u * triangles;
    subdivide_records[0].dropped = 0u;
    set_counts[subdivide.triangles_slot].count = 4u * triangles;
    set_counts[subdivide.triangles_slot].dropped = 0u;
}

@compute @workgroup_size(1)
fn subdivide_vertices_count_main() {
    set_counts[subdivide.vertices_slot].count =
        set_counts[subdivide.vertices_in_slot].count + atomicLoad(&set_accepted.count);
    set_counts[subdivide.vertices_slot].dropped = 0u;
}
