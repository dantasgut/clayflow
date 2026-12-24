// Os triângulos de `set.cellsMesh` (spec 050; a descrição da malha em anéis está em `set_cells_mesh_common`).
// Requer: set_common, set_cells_mesh_common, cells_mesh, mesh_triangles_out.

// Os triângulos: dois por célula, anti-horários vistos de +y. Os índices não dependem dos valores do campo.
@compute @workgroup_size(SCAN_GROUP)
fn cells_mesh_triangles_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    let n = cells_mesh.cells;
    let levels = cells_mesh.levels;
    let first = n * n;
    let per = (3u * n * n) / 4u;
    if (i >= first + (levels - 1u) * per) { return; }
    var a = 0u;
    var stride = n + 1u;
    if (i < first) {
        a = (i / n) * (n + 1u) + i % n;
    } else {
        let level = 1u + (i - first) / per;
        var rest = (i - first) % per;
        var base = ring_first_vertex(level, n);
        // Os índices são os mesmos para qualquer posição do buraco: os retângulos mudam de lugar, não de tamanho.
        for (var piece = 0u; piece < 6u; piece++) {
            let r = ring_piece(piece, n, vec2u(0u));
            let quads = r.z * r.w;
            if (rest < quads) {
                stride = r.z + 1u;
                a = base + (rest / r.z) * stride + rest % r.z;
                break;
            }
            rest -= quads;
            base += (r.z + 1u) * (r.w + 1u);
        }
    }
    let b = a + 1u;
    let c = a + stride;
    let e = c + 1u;
    mesh_triangles_out[2u * i] = MeshTriangle(a, c, b);
    mesh_triangles_out[2u * i + 1u] = MeshTriangle(b, c, e);
}
