// A faixa dos triângulos de um colisor de malha com o contato pelos triângulos (spec 046, T072), montada na GPU na
// criação: depois das cópias do campo (`surface_collider_hit.wgsl`), os vértices, os nós da árvore de volumes deles
// (o construtor único do motor, `gpu/shaders/lbvh.ts`, pela peça `PairTree`) e as normais vizinhas de cada aresta;
// por último o cabeçalho (a palavra 63, os triângulos), que marca a faixa pronta — antes disso o contato é o do campo.
// Requer: `surface_collider_common` (os parâmetros `bake`), `bake_field`, `mesh_vertices`, `ray_common`,
// `collision_tree_nodes`. As caixas para o construtor ficam noutro módulo (`surface_mesh_boxes.wgsl`): os parâmetros
// dele são os da construção (`build`), e dois uniformes dinâmicos no mesmo programa não cabem.

// A primeira palavra da faixa no pool do campo.
fn scb_mesh_region() -> u32 {
    return bake.field_first + bake.copies * bake.copy_stride;
}

fn scb_mesh_vertex(t: u32, k: u32) -> vec3f {
    return mesh_vertices[3u * t + k].position.xyz;
}

// Os vértices na faixa.
@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_copy_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (t >= bake.tris) { return; }
    let base = scb_mesh_region() + 12u * t;
    for (var k = 0u; k < 3u; k++) {
        let v = scb_mesh_vertex(t, k);
        bake_field[base + 4u * k] = v.x;
        bake_field[base + 4u * k + 1u] = v.y;
        bake_field[base + 4u * k + 2u] = v.z;
        bake_field[base + 4u * k + 3u] = 1.0;
    }
}

// Os nós da árvore na faixa (2n − 1, duas palavras `vec4u` cada).
@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_nodes_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i + 1u >= 2u * bake.tris) { return; }
    let base = scb_mesh_region() + 12u * bake.tris + 8u * i;
    let a = collision_tree_nodes[2u * i].word;
    let b = collision_tree_nodes[2u * i + 1u].word;
    for (var k = 0u; k < 4u; k++) {
        bake_field[base + k] = bitcast<f32>(a[k]);
        bake_field[base + 4u + k] = bitcast<f32>(b[k]);
    }
}

// Profundidade da pilha e nós visitados na procura do vizinho de uma aresta.
const SCB_MESH_STACK: u32 = 32u;
const SCB_MESH_BUDGET: u32 = 512u;

// O mesmo vértice (as malhas soltas repetem as posições de cada triângulo).
fn scb_mesh_same(a: vec3f, b: vec3f, tolerance: f32) -> bool {
    return all(abs(a - b) <= vec3f(tolerance));
}

// A normal do triângulo `u`.
fn scb_mesh_normal(u: u32) -> vec3f {
    let a = scb_mesh_vertex(u, 0u);
    return normalize(cross(scb_mesh_vertex(u, 1u) - a, scb_mesh_vertex(u, 2u) - a));
}

// A normal do vizinho de cada aresta (ab, bc, ca) do triângulo: o outro triângulo com os dois vértices dela, pela
// árvore; sem vizinho (a borda de uma malha aberta), `w` = 0.
@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_neighbors_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (t >= bake.tris) { return; }
    let out = scb_mesh_region() + 12u * bake.tris + 8u * (2u * bake.tris - 1u) + 12u * t;
    for (var k = 0u; k < 3u; k++) {
        let p = scb_mesh_vertex(t, k);
        let q = scb_mesh_vertex(t, (k + 1u) % 3u);
        let tolerance = 1e-6 * max(1.0, max(max(abs(p.x), abs(p.y)), max(abs(p.z), length(q - p))));
        let lo = min(p, q) - vec3f(tolerance);
        let hi = max(p, q) + vec3f(tolerance);
        var found = vec4f(0.0);
        var stack: array<u32, SCB_MESH_STACK>;
        stack[0] = 0u;
        var top = 1u;
        var budget = SCB_MESH_BUDGET;
        while (top > 0u && budget > 0u && found.w == 0.0) {
            budget -= 1u;
            top -= 1u;
            let node = ray_node_words(collision_tree_nodes[2u * stack[top]].word, collision_tree_nodes[2u * stack[top] + 1u].word);
            if (any(node.lo > hi) || any(node.hi < lo)) { continue; }
            if ((node.left & RAY_LEAF) != 0u) {
                let u = node.right;
                if (u == t) { continue; }
                var hits = 0u;
                for (var j = 0u; j < 3u; j++) {
                    let w = scb_mesh_vertex(u, j);
                    if (scb_mesh_same(w, p, tolerance) || scb_mesh_same(w, q, tolerance)) { hits += 1u; }
                }
                if (hits >= 2u) { found = vec4f(scb_mesh_normal(u), 1.0); }
                continue;
            }
            if (top + 2u > SCB_MESH_STACK) { break; }
            stack[top] = node.left;
            stack[top + 1u] = node.right;
            top += 2u;
        }
        bake_field[out + 4u * k] = found.x;
        bake_field[out + 4u * k + 1u] = found.y;
        bake_field[out + 4u * k + 2u] = found.z;
        bake_field[out + 4u * k + 3u] = found.w;
    }
}

// O cabeçalho da faixa (uma invocação, por último): onde ela começa e quantos triângulos — a malha passa a colidir
// pelos triângulos.
@compute @workgroup_size(1)
fn scb_mesh_header_main() {
    bake_field[bake.field_first + 62u] = bitcast<f32>(bake.copies * bake.copy_stride);
    bake_field[bake.field_first + 63u] = bitcast<f32>(bake.tris);
}
