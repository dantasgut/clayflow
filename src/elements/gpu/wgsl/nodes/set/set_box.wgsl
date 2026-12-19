// Nó `set.box` (spec 049): caixa centrada na origem de lados `size`, com quatro vértices por face (normais planas) e
// dois triângulos por face, anti-horários vistos de fora. A face `f` é a do eixo `f / 2`, no lado + (par) ou − (ímpar);
// o canto `c` da face fica em (2a − 1, 2b − 1) nos dois outros eixos (a = bit 0, b = bit 1), com uv = (a, b).
// Uma invocação por vértice (24); as 6 primeiras também escrevem os dois triângulos da face.
// Requer: set_common, box, mesh_vertices_out, mesh_triangles_out.

fn box_axis(k: u32) -> vec3f {
    return vec3f(f32(k == 0u), f32(k == 1u), f32(k == 2u));
}

@compute @workgroup_size(SCAN_GROUP)
fn box_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i < 24u) {
        let f = i / 4u;
        let c = i % 4u;
        let k = f / 2u;
        let side = 1.0 - 2.0 * f32(f % 2u);
        let n = box_axis(k) * side;
        // U × V = n: no lado −, U troca de sinal.
        let u = box_axis((k + 1u) % 3u) * side;
        let v = box_axis((k + 2u) % 3u);
        let a = f32(c & 1u);
        let b = f32(c >> 1u);
        let p = 0.5 * box.size.xyz * (n + u * (2.0 * a - 1.0) + v * (2.0 * b - 1.0));
        mesh_vertices_out[i] = MeshVertex(p.x, p.y, p.z, n.x, n.y, n.z, a, b);
    }
    if (i < 6u) {
        let o = 4u * i;
        mesh_triangles_out[2u * i] = MeshTriangle(o, o + 1u, o + 2u);
        mesh_triangles_out[2u * i + 1u] = MeshTriangle(o + 1u, o + 3u, o + 2u);
    }
}
