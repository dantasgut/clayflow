// A coloração de arestas só na GPU (`GraphColorRounds`, o modo por quadro do `GraphColorer`): arestas da mesma cor não
// compartilham vértice. Por rodadas com orçamento — em cada uma, cada aresta sem cor disputa os vértices dela (fica a
// de maior chave; a segunda chave desempata) e a que ganhou todos toma a menor cor livre neles (um bit por cor nas
// marcas de cada vértice). A aresta que não acha cor abaixo do teto, ou que as rodadas não alcançam, fica na cor de
// sobra (`max_colors`). Depois as arestas de cada cor contadas, os intervalos, a lista por cor e os argumentos do
// despacho indireto de cada cor. Nada volta à CPU: a contagem das arestas vem de um buffer (`gcr_count`).
//
// Cada aresta é `vec4u(u, v, chave, desempate)`: os dois vértices (`NONE`: o lado não é vértice — um corpo parado, que
// não é escrito); as chaves são de quem chama, e um par de arestas que partilha vértice não pode ter as duas iguais
// (a disputa não depende da ordem das invocações: o resultado se repete). A aresta com os dois lados `NONE` não conta.
// Requer: `gc_rounds_layout`, `NONE`, `WORKGROUP_SIZE`, `gcr_params`, `gcr_edges`, `gcr_count`, `gcr_marks`,
// `gcr_claim`, `gcr_tiebreak`, `gcr_color`, `gcr_state`, `gcr_order`, `gcr_args` (cada programa, os que usa).

fn gcr_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

fn gcr_count_of() -> u32 {
    return min(gcr_count[gcr_params.count_word], arrayLength(&gcr_edges));
}

fn gcr_groups(count: u32) -> vec4u {
    let groups = (count + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
    return vec4u(min(groups, 65535u), select(1u, (groups + 65534u) / 65535u, groups > 65535u), 1u, 0u);
}

// A aresta `e` existe e ainda disputa?
fn gcr_open(e: u32) -> bool {
    if (e >= gcr_count_of()) { return false; }
    let edge = gcr_edges[e];
    return (edge.x != NONE || edge.y != NONE) && gcr_color[e] == GC_UNSET;
}

// Os argumentos do despacho que percorre as arestas (uma invocação, antes de tudo).
@compute @workgroup_size(1)
fn gcr_args_main() {
    gcr_args[GC_ARGS_ALL] = gcr_groups(gcr_count_of());
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gcr_begin_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let e = gcr_index(gid3, nwg);
    if (e >= gcr_count_of()) { return; }
    gcr_color[e] = GC_UNSET;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gcr_claim_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let e = gcr_index(gid3, nwg);
    if (!gcr_open(e)) { return; }
    let edge = gcr_edges[e];
    if (edge.x != NONE) { atomicMax(&gcr_claim[edge.x], edge.z); }
    if (edge.y != NONE) { atomicMax(&gcr_claim[edge.y], edge.z); }
}

// O desempate: as arestas que ficaram com a primeira chave nos vértices delas põem a segunda.
@compute @workgroup_size(WORKGROUP_SIZE)
fn gcr_tiebreak_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let e = gcr_index(gid3, nwg);
    if (!gcr_open(e)) { return; }
    let edge = gcr_edges[e];
    if (edge.x != NONE && atomicLoad(&gcr_claim[edge.x]) != edge.z) { return; }
    if (edge.y != NONE && atomicLoad(&gcr_claim[edge.y]) != edge.z) { return; }
    if (edge.x != NONE) { atomicMax(&gcr_tiebreak[edge.x], edge.w); }
    if (edge.y != NONE) { atomicMax(&gcr_tiebreak[edge.y], edge.w); }
}

// O fim da rodada: a aresta que ficou com os vértices dela (as duas chaves) toma a menor cor livre neles.
@compute @workgroup_size(WORKGROUP_SIZE)
fn gcr_resolve_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let e = gcr_index(gid3, nwg);
    if (!gcr_open(e)) { return; }
    let edge = gcr_edges[e];
    if (edge.x != NONE
        && (atomicLoad(&gcr_claim[edge.x]) != edge.z || atomicLoad(&gcr_tiebreak[edge.x]) != edge.w)) { return; }
    if (edge.y != NONE
        && (atomicLoad(&gcr_claim[edge.y]) != edge.z || atomicLoad(&gcr_tiebreak[edge.y]) != edge.w)) { return; }
    // Os vértices são só desta aresta nesta rodada: as marcas deles não mudam por outra.
    var used = 0u;
    if (edge.x != NONE) { used |= atomicLoad(&gcr_marks[edge.x]); }
    if (edge.y != NONE) { used |= atomicLoad(&gcr_marks[edge.y]); }
    // Até 32 cores: a segunda palavra das marcas vai cheia, todos os bits (o valor de `NONE`; a conta comum, `color_pick`).
    let color = color_pick(used, NONE, gcr_params.max_colors);
    if (color < gcr_params.max_colors) {
        if (edge.x != NONE) { atomicOr(&gcr_marks[edge.x], 1u << color); }
        if (edge.y != NONE) { atomicOr(&gcr_marks[edge.y], 1u << color); }
    }
    gcr_color[e] = color;
}

// O fim da rodada: as disputas dos vértices recomeçam (cada aresta solta os dela), para a rodada seguinte no mesmo
// passe, sem zerar os buffers inteiros.
@compute @workgroup_size(WORKGROUP_SIZE)
fn gcr_release_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let e = gcr_index(gid3, nwg);
    if (e >= gcr_count_of()) { return; }
    let edge = gcr_edges[e];
    if (edge.x != NONE) {
        atomicStore(&gcr_claim[edge.x], 0u);
        atomicStore(&gcr_tiebreak[edge.x], 0u);
    }
    if (edge.y != NONE) {
        atomicStore(&gcr_claim[edge.y], 0u);
        atomicStore(&gcr_tiebreak[edge.y], 0u);
    }
}

// As arestas de cada cor contadas; a que as rodadas não alcançaram vai para a de sobra.
@compute @workgroup_size(WORKGROUP_SIZE)
fn gcr_count_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let e = gcr_index(gid3, nwg);
    if (e >= gcr_count_of()) { return; }
    let edge = gcr_edges[e];
    if (edge.x == NONE && edge.y == NONE) { return; }
    var color = gcr_color[e];
    if (color == GC_UNSET) {
        color = gcr_params.max_colors;
        gcr_color[e] = color;
    }
    atomicAdd(&gcr_state[color], 1u);
}

// Os intervalos das cores na lista e os argumentos do despacho de cada uma (uma invocação).
@compute @workgroup_size(1)
fn gcr_ranges_main() {
    var offset = 0u;
    for (var c = 0u; c < GC_SLOTS; c++) {
        if (c > gcr_params.max_colors) { break; }
        let count = atomicLoad(&gcr_state[c]);
        atomicStore(&gcr_state[2u * GC_SLOTS + c], offset);
        offset += count;
        gcr_args[c] = gcr_groups(count);
    }
}

// A lista das arestas por cor: cada aresta na faixa da cor dela.
@compute @workgroup_size(WORKGROUP_SIZE)
fn gcr_scatter_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let e = gcr_index(gid3, nwg);
    if (e >= gcr_count_of()) { return; }
    let edge = gcr_edges[e];
    if (edge.x == NONE && edge.y == NONE) { return; }
    let color = gcr_color[e];
    let at = atomicLoad(&gcr_state[2u * GC_SLOTS + color]) + atomicAdd(&gcr_state[GC_SLOTS + color], 1u);
    gcr_order[at] = e;
}
