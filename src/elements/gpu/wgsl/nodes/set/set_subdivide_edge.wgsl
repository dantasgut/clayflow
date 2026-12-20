// Nó `set.subdivide` (spec 049): a chave da aresta e = 3t + k do triângulo t (k = 0: a–b; 1: b–c; 2: c–a) — o menor e o
// maior índice de vértice.
// Requer: mesh_triangles_in.

fn subdivide_edge(e: u32) -> vec2u {
    let t = mesh_triangles_in[e / 3u];
    let k = e % 3u;
    var p = vec2u(t.a, t.b);
    if (k == 1u) { p = vec2u(t.b, t.c); }
    if (k == 2u) { p = vec2u(t.c, t.a); }
    return vec2u(min(p.x, p.y), max(p.x, p.y));
}
