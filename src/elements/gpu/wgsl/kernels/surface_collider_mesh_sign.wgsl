// Construção de um colisor de malha (P2), o sinal da distância. Na superfície paramétrica o sinal sai da normal
// interpolada no ponto mais próximo; numa malha de arestas vivas isso erra longe da superfície (o triângulo que o jump
// flooding acha nem sempre é o mais próximo, e a normal de uma face não diz o lado de quem está além da aresta dela).
// Na malha fechada (`bake.nv` ≠ 0) o sinal é a paridade: o nó está dentro se o raio dele na direção +x cruza um número
// ímpar de faces. Cada triângulo marca, em cada coluna (y, z) cujo raio o atravessa, os nós antes do cruzamento —
// um bit por nó em `bake_cells`, livre depois da semeadura. O raio passa um pouco fora do nó, para não cair numa aresta
// ou num vértice comum a dois triângulos. Na malha aberta, o sinal é o da normal da face do triângulo achado.
// Requer: surface_collider_build (os auxiliares e os buffers da construção).

/** Nós em x, e colunas em y, percorridos por invocação da paridade, no máximo (a maior resolução do campo). */
const SCB_MESH_SPAN: u32 = 256u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let it = scb_item(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, bake.cells);
    if (it.k >= scb_copies()) { return; }
    atomicStore(&bake_cells[it.k * bake.cells + it.i], 0u);
}

// Uma invocação por triângulo e por fatia z do campo: a fatia fora do triângulo sai na hora, e na que o corta só as
// colunas da faixa em y dele são testadas (C15: uma invocação por triângulo e por coluna custava 16 ms com 100 mil
// triângulos a 64³).
@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_parity_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let it = scb_item(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, bake.tris * bake.nz);
    let k = it.k;
    if (k >= scb_copies() || bake.nv == 0u) { return; }
    let t = it.i / bake.nz;
    let cz = it.i % bake.nz;
    let s = scb_triangle(t);
    let pa = scb_point(k, s.x);
    let pb = scb_point(k, s.y);
    let pc = scb_point(k, s.z);
    if (pa.w == 0.0 || pb.w == 0.0 || pc.w == 0.0) { return; }
    let a = pa.xyz;
    let b = pb.xyz;
    let c = pc.xyz;
    let lo = scb_lo(k);
    let step = (scb_hi(k) - lo) / vec3f(max(scb_dims(), vec3u(2u)) - vec3u(1u));
    let rz = lo.z + (f32(cz) + 0.0071) * step.z;
    if (rz < min(a.z, min(b.z, c.z)) || rz > max(a.z, max(b.z, c.z))) { return; }
    // O ponto (ry, rz) no triângulo projetado em (y, z), pelas coordenadas baricêntricas.
    let d = (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y);
    if (abs(d) < 1.0e-20) { return; }
    // As colunas da faixa em y do triângulo (com uma de folga de cada lado: o teste exato é o baricêntrico).
    var first = 0u;
    var last = bake.ny - 1u;
    if (step.y > 0.0) {
        first = u32(clamp(floor((min(a.y, min(b.y, c.y)) - lo.y) / step.y) - 1.0, 0.0, f32(bake.ny - 1u)));
        last = u32(clamp(ceil((max(a.y, max(b.y, c.y)) - lo.y) / step.y) + 1.0, 0.0, f32(bake.ny - 1u)));
    }
    for (var n = 0u; n < SCB_MESH_SPAN; n++) {
        let cy = first + n;
        if (cy > last) { break; }
        let ry = lo.y + (f32(cy) + 0.0037) * step.y;
        let u = ((ry - a.y) * (c.z - a.z) - (rz - a.z) * (c.y - a.y)) / d;
        let v = ((b.y - a.y) * (rz - a.z) - (b.z - a.z) * (ry - a.y)) / d;
        if (u < 0.0 || v < 0.0 || u + v > 1.0) { continue; }
        let x = a.x + u * (b.x - a.x) + v * (c.x - a.x);
        for (var cx = 0u; cx < SCB_MESH_SPAN; cx++) {
            if (cx >= bake.nx || lo.x + f32(cx) * step.x >= x) { break; }
            atomicXor(&bake_cells[k * bake.cells + scb_cell_index(vec3u(cx, cy, cz))], 1u);
        }
    }
}

// Distância com sinal final da malha: exata ao triângulo do nó; o sinal pela paridade (fechada) ou pela normal da face
// (aberta). Nó sem triângulo: longe.
@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_finish_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let it = scb_item(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, bake.cells);
    let i = it.i;
    let k = it.k;
    if (k >= scb_copies()) { return; }
    let t = atomicLoad(&bake_ids[(k * 2u + bake.parity) * bake.cells + i]);
    let out = scb_base(k) + SCB_HEADER + i;
    let lo = scb_lo(k);
    let far = 2.0 * length(scb_hi(k) - lo) + 1.0;
    let inside = (atomicLoad(&bake_cells[k * bake.cells + i]) & 1u) == 1u;
    if (t == SCB_NONE) {
        bake_field[out] = select(far, -far, inside && bake.nv != 0u);
        return;
    }
    let p = scb_node(k, scb_cell_coords(i));
    let s = scb_triangle(t);
    let a = scb_point(k, s.x).xyz;
    let b = scb_point(k, s.y).xyz;
    let c = scb_point(k, s.z).xyz;
    let cl = scb_closest(p, a, b, c);
    let d = length(p - cl.point);
    let behind = dot(p - cl.point, cross(b - a, c - a)) < 0.0;
    bake_field[out] = select(d, -d, select(behind, inside, bake.nv != 0u));
}
