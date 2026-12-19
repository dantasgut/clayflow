// Nó `set.subdivide` (spec 049): as arestas partilhadas, por tabela hash. A aresta k do triângulo t tem o número
// e = 3t + k (k = 0: a–b; 1: b–c; 2: c–a) e a chave (menor índice, maior índice). A dona de uma chave é a aresta de
// menor número com ela — a mesma a cada execução, qualquer que seja a ordem das invocações: cada casa da tabela guarda
// o número (+ 1) de uma aresta da chave, tomada por troca atômica e abaixada por mínimo atômico.
// Requer: set_common, set_count, subdivide, subdivide_edge, subdivide_table, subdivide_owner.

fn subdivide_hash(edge: vec2u) -> u32 {
    var h = (edge.x * 0x9E3779B1u) ^ (edge.y * 0x85EBCA6Bu + 0x7F4A7C15u);
    h ^= h >> 15u;
    h *= 0x2C1B3C6Du;
    h ^= h >> 12u;
    return h & subdivide.table_mask;
}

// Põe a aresta e na tabela (no máximo uma volta inteira: a tabela tem pelo menos o dobro das arestas).
fn subdivide_insert(e: u32) {
    let edge = subdivide_edge(e);
    var at = subdivide_hash(edge);
    for (var n = 0u; n <= 2u * subdivide.table_mask + 1u; n++) {
        let r = atomicCompareExchangeWeak(&subdivide_table[at], 0u, e + 1u);
        if (r.exchanged) { return; }
        // A troca fraca pode falhar com a casa ainda vazia: tenta de novo na mesma casa.
        if (r.old_value != 0u) {
            if (all(subdivide_edge(r.old_value - 1u) == edge)) {
                atomicMin(&subdivide_table[at], e + 1u);
                return;
            }
            at = (at + 1u) & subdivide.table_mask;
        }
    }
}

// A dona da chave da aresta e (ela mesma se não achar — não acontece com a tabela cheia pela metade).
fn subdivide_find(e: u32) -> u32 {
    let edge = subdivide_edge(e);
    var at = subdivide_hash(edge);
    for (var n = 0u; n <= subdivide.table_mask; n++) {
        let held = atomicLoad(&subdivide_table[at]);
        if (held == 0u) { return e; }
        if (all(subdivide_edge(held - 1u) == edge)) { return held - 1u; }
        at = (at + 1u) & subdivide.table_mask;
    }
    return e;
}

// Passo 1 (um por triângulo): as três arestas na tabela.
@compute @workgroup_size(SCAN_GROUP)
fn subdivide_insert_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(subdivide.triangles_in_slot, 0u)) { return; }
    subdivide_insert(3u * i);
    subdivide_insert(3u * i + 1u);
    subdivide_insert(3u * i + 2u);
}

// Passo 2 (um por triângulo): a dona de cada aresta.
@compute @workgroup_size(SCAN_GROUP)
fn subdivide_owner_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(subdivide.triangles_in_slot, 0u)) { return; }
    subdivide_owner[3u * i] = subdivide_find(3u * i);
    subdivide_owner[3u * i + 1u] = subdivide_find(3u * i + 1u);
    subdivide_owner[3u * i + 2u] = subdivide_find(3u * i + 2u);
}
