// Os vértices de `set.cellsMesh` (spec 050; a descrição da malha em anéis está em `set_cells_mesh_common`).
// Requer: set_common, set_cells_mesh_common, cells_mesh, cell_grid_in, mesh_vertices_out, cells_mesh_height,
// cells_mesh_shift, cells_mesh_mark.

// Onde o nível anterior caiu dentro do nível `level`: 0 ou 1 em cada eixo (0 no nível 0).
fn ring_shift(level: u32, n: u32) -> vec2u {
    if (level == 0u) { return vec2u(0u); }
    let coarse = cell_grid_in[level];
    let fine = cell_grid_in[level - 1u];
    let offset = (vec2f(fine.origin_x, fine.origin_z) - vec2f(coarse.origin_x, coarse.origin_z)) / coarse.cell;
    return vec2u(clamp(vec2i(round(offset)) - vec2i(i32(n / 4u)), vec2i(0), vec2i(1)));
}

// A altura do ponto (gx, gy) da grade do nível `level`.
fn ring_height(level: u32, g: vec2i, n: u32) -> f32 {
    let s = n + 1u;
    let c = clamp(g, vec2i(0), vec2i(i32(n)));
    return cells_mesh_height(level * s * s + u32(c.y) * s + u32(c.x));
}

// A coordenada de textura do ponto (gx, gy) da grade do nível `level`, que fica em `plane` no plano.
fn ring_mark(level: u32, g: vec2i, n: u32, plane: vec2f) -> vec2f {
    let s = n + 1u;
    let c = clamp(g, vec2i(0), vec2i(i32(n)));
    return cells_mesh_mark(level * s * s + u32(c.y) * s + u32(c.x), plane);
}

// O deslocamento horizontal (x, —, z) do ponto (gx, gy) da grade do nível `level`.
fn ring_offset(level: u32, g: vec2i, n: u32) -> vec3f {
    let s = n + 1u;
    let c = clamp(g, vec2i(0), vec2i(i32(n)));
    return cells_mesh_shift(level * s * s + u32(c.y) * s + u32(c.x));
}

// A altura e a inclinação (dh/dx, dh/dz) no ponto (gx, gy) do nível `level`.
fn ring_sample(level: u32, g: vec2i, n: u32) -> vec3f {
    let cell = cell_grid_in[level].cell;
    let dx = (ring_height(level, g + vec2i(1, 0), n) - ring_height(level, g - vec2i(1, 0), n)) / (2.0 * cell);
    let dz = (ring_height(level, g + vec2i(0, 1), n) - ring_height(level, g - vec2i(0, 1), n)) / (2.0 * cell);
    return vec3f(ring_height(level, g, n), dx, dz);
}

@compute @workgroup_size(SCAN_GROUP)
fn cells_mesh_vertices_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    let n = cells_mesh.cells;
    let levels = cells_mesh.levels;
    let first = (n + 1u) * (n + 1u);
    let per = ring_vertices(n);
    if (i >= first + (levels - 1u) * per) { return; }
    var level = 0u;
    var local = i;
    if (i >= first) {
        level = 1u + (i - first) / per;
        local = (i - first) % per;
    }
    // O nível só muda com ele mesmo, com o anterior (o buraco) ou com o seguinte (a transição).
    var fresh = cell_grid_in[level].fresh;
    if (level > 0u) { fresh |= cell_grid_in[level - 1u].fresh; }
    if (level + 1u < levels) { fresh |= cell_grid_in[level + 1u].fresh; }
    if (fresh == 0u) { return; }

    var g = vec2u(local % (n + 1u), local / (n + 1u));
    if (level > 0u) {
        let d = ring_shift(level, n);
        var rest = local;
        for (var piece = 0u; piece < 6u; piece++) {
            let r = ring_piece(piece, n, d);
            let size = (r.z + 1u) * (r.w + 1u);
            if (rest < size) {
                g = r.xy + vec2u(rest % (r.z + 1u), rest / (r.z + 1u));
                break;
            }
            rest -= size;
        }
    }
    let grid = cell_grid_in[level];
    let own = ring_sample(level, vec2i(g), n);
    var p = vec2f(grid.origin_x, grid.origin_z) + vec2f(g) * grid.cell;
    var value = own;
    var offset = ring_offset(level, vec2i(g), n);
    var mark = ring_mark(level, vec2i(g), n, p);
    if (level + 1u < levels) {
        // A transição para o nível seguinte, na faixa junto à borda de fora.
        let edge = min(min(g.x, n - g.x), min(g.y, n - g.y));
        let band = f32(n / 8u);
        let alpha = clamp(1.0 - f32(edge) / band, 0.0, 1.0);
        if (alpha > 0.0) {
            let even = g - (g & vec2u(1u));
            let next = cell_grid_in[level + 1u];
            let world = vec2f(grid.origin_x, grid.origin_z) + vec2f(even) * grid.cell;
            let at = vec2i(round((world - vec2f(next.origin_x, next.origin_z)) / next.cell));
            // O ponto e a altura pela conta do nível seguinte: na borda (alpha = 1) o vértice é, bit a bit, o dele.
            p = mix(p, vec2f(next.origin_x, next.origin_z) + vec2f(at) * next.cell, alpha);
            value = mix(own, ring_sample(level + 1u, at, n), alpha);
            offset = mix(offset, ring_offset(level + 1u, at, n), alpha);
            mark = mix(mark, ring_mark(level + 1u, at, n, vec2f(next.origin_x, next.origin_z) + vec2f(at) * next.cell), alpha);
        }
    }
    let normal = normalize(vec3f(-value.y, 1.0, -value.z));
    // A coordenada de textura é o ponto do plano antes do deslocamento horizontal (quem pinta lê as ondas ali).
    mesh_vertices_out[ring_first_vertex(level, n) + local] = MeshVertex(p.x + offset.x, value.x, p.y + offset.z, normal.x, normal.y, normal.z, mark.x, mark.y);
}
