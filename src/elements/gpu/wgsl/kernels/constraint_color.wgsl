// A coloração das restrições de um corpo na GPU (spec 045, T074), instanciada por tipo de restrição
// (`physics/shaders/coloring.ts` troca os {{…}}): um grupo de trabalho por faixa de corpo. Por rodadas (Jones e
// Plassmann 1993): cada restrição sem cor disputa os nós dela pela chave dela (um embaralhamento bijetivo do índice —
// chaves únicas, e o resultado não depende da ordem das invocações); a que ganha todos os nós toma a menor cor que
// nenhum deles tem, e as que ganham numa rodada não compartilham nó. Depois a contagem por cor ordena o trecho do corpo
// (cada cor contígua, como o solver percorre) e a faixa recebe quantas cores há. Roda quando a topologia muda, não por
// quadro; uma restrição que não acha cor abaixo do teto fica na cor do teto, que o solver não percorre.

const CC_MAX: u32 = {{MAX}}u;
const CC_NODES: u32 = {{K}}u;
const CC_THREADS: u32 = 256u;
/** Teto das rodadas e dos trechos de 256 por passe (orçamento dos laços). */
const CC_ROUNDS: u32 = 1024u;
const CC_CHUNKS: u32 = 16384u;
/** Sem cor ainda: a sentinela comum do motor. */
const CC_UNCOLORED: u32 = NONE;

var<workgroup> cc_first: u32;
var<workgroup> cc_count: u32;
var<workgroup> cc_left: atomic<u32>;
var<workgroup> cc_left_seen: u32;
var<workgroup> cc_counts: array<atomic<u32>, 65>;
var<workgroup> cc_starts: array<u32, 65>;

/** A chave da restrição `k`: o `pcg_hash` do motor, uma bijeção dos 32 bits (chaves únicas). */
fn cc_key(k: u32) -> u32 {
    return pcg_hash(k);
}

/** Os nós da restrição no slot `s`. */
fn cc_nodes(s: u32) -> array<u32, {{K}}> {
    let r = {{RECORDS}}[s];
    return array<u32, {{K}}>({{NODES}});
}

/** A menor cor livre nos dois bits de palavras `lo` (0..31) e `hi` (32..63); o teto se nenhuma. */
fn cc_free(lo: u32, hi: u32) -> u32 {
    if (~lo != 0u) { return min(countTrailingZeros(~lo), CC_MAX); }
    if (~hi != 0u) { return min(32u + countTrailingZeros(~hi), CC_MAX); }
    return CC_MAX;
}

@compute @workgroup_size(256)
fn {{ENTRY}}(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    // Índice linear (Dispatcher.invocations: os grupos em x/y); o grupo é a faixa do corpo.
    let body = (gid3.x + gid3.y * nwg.x * 256u) / CC_THREADS;
    if (lid == 0u) {
        var first = 0u;
        var count = 0u;
        if (body < arrayLength(&{{RANGES}})) {
            let r = {{RANGES}}[body];
            if ({{FILTER}}) {
                first = r.{{FIRST}};
                count = r.{{COUNT}};
            }
        }
        cc_first = first;
        cc_count = count;
    }
    let count = workgroupUniformLoad(&cc_count);
    let first = workgroupUniformLoad(&cc_first);
    if (count == 0u) { return; }
    // Sem cor, e as marcas dos nós zeradas (a disputa e as cores ocupadas, três palavras por nó).
    for (var t = 0u; t < CC_CHUNKS; t++) {
        let k = lid + t * CC_THREADS;
        if (k >= count) { break; }
        {{RECORDS}}[first + k].{{COLOR}} = CC_UNCOLORED;
        let n = cc_nodes(first + k);
        for (var q = 0u; q < CC_NODES; q++) {
            atomicStore(&cc_marks[3u * n[q]], 0u);
            atomicStore(&cc_marks[3u * n[q] + 1u], 0u);
            atomicStore(&cc_marks[3u * n[q] + 2u], 0u);
        }
    }
    storageBarrier();
    workgroupBarrier();
    for (var round = 0u; round < CC_ROUNDS; round++) {
        if (lid == 0u) { atomicStore(&cc_left, 0u); }
        // A disputa: a maior chave em cada nó.
        for (var t = 0u; t < CC_CHUNKS; t++) {
            let k = lid + t * CC_THREADS;
            if (k >= count) { break; }
            if ({{RECORDS}}[first + k].{{COLOR}} != CC_UNCOLORED) { continue; }
            let key = cc_key(k);
            let n = cc_nodes(first + k);
            for (var q = 0u; q < CC_NODES; q++) { atomicMax(&cc_marks[3u * n[q]], key); }
        }
        storageBarrier();
        workgroupBarrier();
        // A que ganhou todos os nós toma a menor cor livre neles.
        for (var t = 0u; t < CC_CHUNKS; t++) {
            let k = lid + t * CC_THREADS;
            if (k >= count) { break; }
            if ({{RECORDS}}[first + k].{{COLOR}} != CC_UNCOLORED) { continue; }
            let key = cc_key(k);
            let n = cc_nodes(first + k);
            var won = true;
            var lo = 0u;
            var hi = 0u;
            for (var q = 0u; q < CC_NODES; q++) {
                won = won && atomicLoad(&cc_marks[3u * n[q]]) == key;
                lo |= atomicLoad(&cc_marks[3u * n[q] + 1u]);
                hi |= atomicLoad(&cc_marks[3u * n[q] + 2u]);
            }
            if (!won) {
                atomicAdd(&cc_left, 1u);
                continue;
            }
            let c = cc_free(lo, hi);
            {{RECORDS}}[first + k].{{COLOR}} = c;
            if (c < CC_MAX) {
                for (var q = 0u; q < CC_NODES; q++) {
                    if (c < 32u) { atomicOr(&cc_marks[3u * n[q] + 1u], 1u << c); }
                    else { atomicOr(&cc_marks[3u * n[q] + 2u], 1u << (c - 32u)); }
                }
            }
        }
        storageBarrier();
        workgroupBarrier();
        // A disputa recomeça na rodada seguinte.
        for (var t = 0u; t < CC_CHUNKS; t++) {
            let k = lid + t * CC_THREADS;
            if (k >= count) { break; }
            let n = cc_nodes(first + k);
            for (var q = 0u; q < CC_NODES; q++) { atomicStore(&cc_marks[3u * n[q]], 0u); }
        }
        if (lid == 0u) { cc_left_seen = atomicLoad(&cc_left); }
        storageBarrier();
        workgroupBarrier();
        if (workgroupUniformLoad(&cc_left_seen) == 0u) { break; }
    }
    // A ordem por cor: a contagem, o começo de cada cor e o trecho copiado na ordem nova.
    if (lid <= CC_MAX) { atomicStore(&cc_counts[lid], 0u); }
    workgroupBarrier();
    for (var t = 0u; t < CC_CHUNKS; t++) {
        let k = lid + t * CC_THREADS;
        if (k >= count) { break; }
        atomicAdd(&cc_counts[min({{RECORDS}}[first + k].{{COLOR}}, CC_MAX)], 1u);
    }
    workgroupBarrier();
    if (lid == 0u) {
        var sum = 0u;
        var used = 0u;
        for (var c = 0u; c <= CC_MAX; c++) {
            cc_starts[c] = sum;
            let n = atomicLoad(&cc_counts[c]);
            if (c < CC_MAX && n > 0u) { used = c + 1u; }
            sum += n;
            atomicStore(&cc_counts[c], 0u);
        }
        {{RANGES}}[body].{{COLORS}} = used;
    }
    workgroupBarrier();
    for (var t = 0u; t < CC_CHUNKS; t++) {
        let k = lid + t * CC_THREADS;
        if (k >= count) { break; }
        let c = min({{RECORDS}}[first + k].{{COLOR}}, CC_MAX);
        let at = cc_starts[c] + atomicAdd(&cc_counts[c], 1u);
        {{SCRATCH}}[first + at] = {{RECORDS}}[first + k];
    }
    storageBarrier();
    workgroupBarrier();
    for (var t = 0u; t < CC_CHUNKS; t++) {
        let k = lid + t * CC_THREADS;
        if (k >= count) { break; }
        {{RECORDS}}[first + k] = {{SCRATCH}}[first + k];
    }
}
