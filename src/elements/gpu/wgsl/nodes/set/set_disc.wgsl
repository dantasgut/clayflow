// Nó `set.disc` (spec 049): disco de raio `radius` no plano y = 0, centrado na origem, com `segments` fatias: um
// centro e segments + 1 vértices na borda (a costura repete o primeiro), normal +y, uv no disco unitário. Cada fatia é
// o triângulo (centro, borda j + 1, borda j), anti-horário visto de +y.
// Uma invocação por vértice; as `segments` primeiras também escrevem o triângulo da fatia.
// Requer: set_common, disc, mesh_vertices_out, mesh_triangles_out.

const DISC_PI: f32 = 3.14159265358979323846;

@compute @workgroup_size(SCAN_GROUP)
fn disc_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    let s = disc.segments;
    if (i < s + 2u) {
        var p = vec3f(0.0);
        var uv = vec2f(0.5);
        if (i > 0u) {
            let phi = 2.0 * DISC_PI * f32(i - 1u) / f32(s);
            p = vec3f(disc.radius * cos(phi), 0.0, disc.radius * sin(phi));
            uv = vec2f(0.5) + 0.5 * vec2f(cos(phi), sin(phi));
        }
        mesh_vertices_out[i] = MeshVertex(p.x, p.y, p.z, 0.0, 1.0, 0.0, uv.x, uv.y);
    }
    if (i < s) {
        mesh_triangles_out[i] = MeshTriangle(0u, 2u + i, 1u + i);
    }
}
