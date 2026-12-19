// Nó `set.cylinder` e `set.cone` (spec 049): tronco de cone de eixo y centrado na origem, raio `radius_bottom` em
// y = −height/2 e `radius_top` em +height/2 (o cone tem o de cima zero), com `segments` fatias. A lateral tem dois
// anéis de segments + 1 vértices (a costura repete a coluna), a normal inclinada pela diferença dos raios e
// uv = (j / segments, anel); cada fatia vira os triângulos (a, c, b) e (b, c, d), anti-horários vistos de fora. Com
// `caps`, as duas tampas: um centro e segments + 1 vértices na borda cada, normais ∓y, uv no disco unitário.
// Uma invocação por vértice; as primeiras também escrevem os triângulos (dois por fatia da lateral, um por fatia de
// cada tampa).
// Requer: set_common, cylinder, mesh_vertices_out, mesh_triangles_out.

const CYLINDER_PI: f32 = 3.14159265358979323846;

fn cylinder_rim(j: u32, radius: f32, y: f32) -> vec3f {
    let phi = 2.0 * CYLINDER_PI * f32(j) / f32(cylinder.segments);
    return vec3f(radius * cos(phi), y, radius * sin(phi));
}

@compute @workgroup_size(SCAN_GROUP)
fn cylinder_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    let s = cylinder.segments;
    let row = s + 1u;
    let half = 0.5 * cylinder.height;
    let side = 2u * row;
    let cap = s + 2u;
    let vertices = side + select(0u, 2u * cap, cylinder.caps != 0u);
    if (i < side) {
        let j = i % row;
        let ring = i / row;
        let radius = select(cylinder.radius_bottom, cylinder.radius_top, ring == 1u);
        let p = cylinder_rim(j, radius, (f32(ring) * 2.0 - 1.0) * half);
        let phi = 2.0 * CYLINDER_PI * f32(j) / f32(s);
        // A normal da lateral: perpendicular à geratriz (a diferença dos raios inclina-a para cima ou para baixo).
        let n = normalize(vec3f(
            cos(phi) * cylinder.height,
            cylinder.radius_bottom - cylinder.radius_top,
            sin(phi) * cylinder.height,
        ));
        mesh_vertices_out[i] = MeshVertex(p.x, p.y, p.z, n.x, n.y, n.z, f32(j) / f32(s), f32(ring));
    } else if (i < vertices) {
        let k = i - side;
        let top = k / cap;
        let local = k % cap;
        let y = (f32(top) * 2.0 - 1.0) * half;
        let radius = select(cylinder.radius_bottom, cylinder.radius_top, top == 1u);
        var p = vec3f(0.0, y, 0.0);
        var uv = vec2f(0.5);
        if (local > 0u) {
            p = cylinder_rim(local - 1u, radius, y);
            let phi = 2.0 * CYLINDER_PI * f32(local - 1u) / f32(s);
            uv = vec2f(0.5) + 0.5 * vec2f(cos(phi), sin(phi));
        }
        mesh_vertices_out[i] = MeshVertex(p.x, p.y, p.z, 0.0, f32(top) * 2.0 - 1.0, 0.0, uv.x, uv.y);
    }
    if (i < s) {
        let a = i;
        let b = i + 1u;
        let c = i + row;
        let d = c + 1u;
        mesh_triangles_out[2u * i] = MeshTriangle(a, c, b);
        mesh_triangles_out[2u * i + 1u] = MeshTriangle(b, c, d);
        if (cylinder.caps != 0u) {
            // A de baixo olha para −y (centro, borda j, borda j + 1); a de cima, para +y (centro, j + 1, j).
            let bottom = side;
            let above = side + cap;
            mesh_triangles_out[2u * s + i] = MeshTriangle(bottom, bottom + 1u + i, bottom + 2u + i);
            mesh_triangles_out[3u * s + i] = MeshTriangle(above, above + 2u + i, above + 1u + i);
        }
    }
}
