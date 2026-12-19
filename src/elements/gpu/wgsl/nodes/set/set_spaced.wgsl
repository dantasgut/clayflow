// Nó `set.distributeSpaced` (spec 049): a distância mínima entre os pontos, por rodadas sobre uma grade de células. Os
// candidatos aceitos pela densidade (`spaced_list`, em ordem) entram na grade pelo lugar; cada um tem um estado — 0:
// por decidir; 1: fica; 2: sai — e uma prioridade tirada do hash (semente, candidato), com o desempate pelo índice. Em
// cada rodada, quem ainda está por decidir sai se algum vizinho a menos de `distance` já ficou, e fica se nenhum vizinho
// por decidir tem prioridade maior. Dois vizinhos nunca ficam na mesma rodada (um deles tem a prioridade menor), então
// a distância mínima vale entre todos os que ficam. A rodada lê um buffer de estado e escreve o outro: o resultado não
// depende da ordem das invocações. Quem chega ao fim das rodadas por decidir sai.
// Requer: set_common, noise, spatial_hash, spaced, grid, spaced_records, spaced_list, spaced_items,
// spaced_cell_start, spaced_cell_count, spaced_cell_items, spaced_state_in, spaced_state_out.

// Itens examinados por célula (o orçamento do laço): além disso, os candidatos da célula não são vistos.
const SPACED_CELL_BUDGET: u32 = 512u;

// A prioridade de j é maior que a de i?
fn spaced_before(j: u32, i: u32) -> bool {
    let hj = hash3(vec3u(spaced.seed, spaced_list[j], 0x5bd1e995u));
    let hi = hash3(vec3u(spaced.seed, spaced_list[i], 0x5bd1e995u));
    return hj < hi || (hj == hi && j < i);
}

// Uma rodada (um por candidato da capacidade).
@compute @workgroup_size(SCAN_GROUP)
fn spaced_round_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= spaced_records[1].count) { return; }
    let state = spaced_state_in[i];
    if (state != 0u) {
        spaced_state_out[i] = state;
        return;
    }
    let p = spaced_items[i].xyz;
    let home = sh_cell(p, grid.cell_size);
    var waits = false;
    var leaves = false;
    for (var n = 0u; n < 27u; n++) {
        let c = home + vec3i(i32(n % 3u), i32((n / 3u) % 3u), i32(n / 9u)) - vec3i(1);
        let bucket = sh_hash(c, grid.table_mask);
        let first = spaced_cell_start[bucket];
        let held = min(spaced_cell_count[bucket], SPACED_CELL_BUDGET);
        for (var k = 0u; k < held; k++) {
            let j = spaced_cell_items[first + k];
            if (j == i) { continue; }
            let q = spaced_items[j];
            // Células diferentes podem cair no mesmo balde: só vale o item cuja célula é a consultada.
            if (q.w < 0.0 || any(sh_cell(q.xyz, grid.cell_size) != c)) { continue; }
            if (distance(p, q.xyz) >= spaced.distance) { continue; }
            let other = spaced_state_in[j];
            if (other == 1u) { leaves = true; }
            if (other == 0u && spaced_before(j, i)) { waits = true; }
        }
    }
    var next = 1u;
    if (waits) { next = 0u; }
    if (leaves) { next = 2u; }
    spaced_state_out[i] = next;
}
