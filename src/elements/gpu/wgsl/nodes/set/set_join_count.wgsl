// Nó `set.joinGeometry` (spec 049): as contagens da malha junta são as somas das contagens das duas entradas.
// Requer: join, set_counts (leitura e escrita).

@compute @workgroup_size(1)
fn join_count_main() {
    set_counts[join.vertices_slot].count =
        set_counts[join.a_vertices_slot].count + set_counts[join.b_vertices_slot].count;
    set_counts[join.vertices_slot].dropped = 0u;
    set_counts[join.triangles_slot].count =
        set_counts[join.a_triangles_slot].count + set_counts[join.b_triangles_slot].count;
    set_counts[join.triangles_slot].dropped = 0u;
}
