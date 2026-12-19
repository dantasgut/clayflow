// Nó `set.sphere` (spec 049): esfera de raio `radius` centrada na origem, com `segments` fatias em volta do eixo y e
// `rings` anéis do polo +y ao −y. O vértice (j, r) fica em raio · (sin θ cos φ, cos θ, sin θ sin φ), θ = π r / rings e
// φ = 2π j / segments, com a normal radial e uv = (j / segments, r / rings); a costura repete a coluna (segments + 1
// por anel). Cada célula vira os triângulos (a, b, c) e (b, d, c), anti-horários vistos de fora (degenerados nos polos).
// Uma invocação por vértice; as segments × rings primeiras também escrevem os dois triângulos da célula.
// Requer: set_common, sphere, mesh_vertices_out, mesh_triangles_out.

const SPHERE_PI: f32 = 3.14159265358979323846;

@compute @workgroup_size(SCAN_GROUP)
fn sphere_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    let s = sphere.segments;
    let rings = sphere.rings;
    let row = s + 1u;
    if (i < row * (rings + 1u)) {
        let su = f32(i % row) / f32(s);
        let sv = f32(i / row) / f32(rings);
        let theta = sv * SPHERE_PI;
        let phi = su * 2.0 * SPHERE_PI;
        let n = vec3f(sin(theta) * cos(phi), cos(theta), sin(theta) * sin(phi));
        let p = n * sphere.radius;
        mesh_vertices_out[i] = MeshVertex(p.x, p.y, p.z, n.x, n.y, n.z, su, sv);
    }
    if (i < s * rings) {
        let a = (i / s) * row + i % s;
        let b = a + 1u;
        let c = a + row;
        let d = c + 1u;
        mesh_triangles_out[2u * i] = MeshTriangle(a, b, c);
        mesh_triangles_out[2u * i + 1u] = MeshTriangle(b, d, c);
    }
}
