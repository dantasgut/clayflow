// Nó `set.realizeCopies` (spec 049): as contagens da malha — as cópias da peça (o registro próprio 0, já preso no teto
// de cópias) vezes os vértices e os triângulos da peça, presas nas capacidades; o que passa fica contado em `dropped`.
// Requer: realize_copies, set_counts (leitura e escrita), realize_copies_records.

@compute @workgroup_size(1)
fn realize_copies_count_main() {
    let copies = realize_copies_records[0].count;
    let per_vertex = set_counts[realize_copies.piece_vertices_slot].count;
    let per_triangle = set_counts[realize_copies.piece_triangles_slot].count;
    let vertices = min(copies * per_vertex, realize_copies.vertex_capacity);
    let triangles = min(copies * per_triangle, realize_copies.triangle_capacity);
    set_counts[realize_copies.vertices_slot].count = vertices;
    set_counts[realize_copies.vertices_slot].dropped = copies * per_vertex - vertices;
    set_counts[realize_copies.triangles_slot].count = triangles;
    set_counts[realize_copies.triangles_slot].dropped = copies * per_triangle - triangles;
}
