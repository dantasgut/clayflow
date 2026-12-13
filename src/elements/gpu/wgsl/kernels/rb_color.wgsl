// A ordem por cores do solve dos contatos (spec 046, R11). O grafo do passo tem os corpos que se movem como vértices e
// os pares em contato como arestas (um par = o bloco de contatos dele; o primeiro contato do bloco fala por ele). Os
// pares são coloridos de modo que dois pares da mesma cor nunca tocam o mesmo corpo: o solve roda cor a cor, e dentro
// de uma cor cada par lê e escreve os corpos dele direto (Gauss-Seidel por cores), sem dividir a massa.
//
// A coloração, na GPU, por rodadas com orçamento: em cada rodada, cada par sem cor disputa os corpos dele (o de maior
// chave fica com o corpo); o par que ganhou os dois toma a menor cor livre nos dois (um bit por cor em cada corpo) e a
// marca. O corpo parado não é vértice (não é escrito): os pares contra o chão não disputam nada por ele. O par que não
// acha cor livre abaixo do teto, ou que as rodadas não alcançam, fica na cor de sobra: é resolvido pela divisão de
// massa (Jacobi), depois das cores.
//
// Depois: os pares de cada cor contados, os intervalos (soma de prefixos de `RB_COLORS + 1` entradas, numa invocação),
// a lista dos pares por cor e os argumentos do despacho indireto de cada cor.
//
// O estado das cores (`rb_color_state`, palavras atômicas): as contagens em `[c]`, os cursores do espalhamento em
// `[RB_COLOR_SLOTS + c]`, o começo de cada cor na lista em `[2 · RB_COLOR_SLOTS + c]`.
// Requer: `rb_params`, `contact_counter`, `collision_contacts`, `contacts` (as linhas do solve: a cor), `bodies`
// (leitura), `hash_address`, `rb_body_colors`, `rb_body_claim`, `rb_body_tiebreak`, `rb_body_overflow`, `rb_color_state`, `rb_color_order`,
// `rb_color_args`.

fn rb_color_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

fn rb_color_active() -> u32 {
    return min(contact_counter[0], rb_params.max_contacts);
}

// O contato `ci` é o primeiro do bloco do par dele?
fn rb_color_leader(ci: u32) -> bool {
    return collision_contacts[ci].first == ci;
}

// O corpo B do contato, se é um vértice do grafo (um corpo que se move); `NONE` se não.
fn rb_color_other(ci: u32) -> u32 {
    let j = collision_contacts[ci].body_b;
    if (j == NONE || j >= rb_params.body_count) { return NONE; }
    if (bodies[j].pos.w == 0.0) { return NONE; }
    return j;
}

// As duas chaves do par na disputa, de misturas diferentes das duas formas: a primeira decide; a segunda desempata os
// pares de um corpo com a mesma primeira (a disputa não depende da ordem das invocações, e dois pares só empatariam
// com as duas iguais, 64 bits).
fn rb_color_key(ci: u32) -> u32 {
    return collision_contacts[ci].key | 1u;
}

fn rb_color_tiebreak(ci: u32) -> u32 {
    let c = collision_contacts[ci];
    return (hash_knuth(c.b ^ 0x5BD1E995u) ^ (c.a * 0x27D4EB2Du)) | 1u;
}

// Grupos de `WORKGROUP_SIZE` para `count` invocações, distribuídos em x/y dentro do limite por dimensão (como
// `Dispatcher.invocations`).
fn rb_color_groups(count: u32) -> vec4u {
    let groups = (count + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
    return vec4u(min(groups, 65535u), select(1u, (groups + 65534u) / 65535u, groups > 65535u), 1u, 0u);
}

// Os argumentos do despacho que percorre todos os contatos do passo (uma invocação, depois da fase estreita): os
// programas por contato rodam sobre os contatos que há, não sobre a capacidade da lista.
@compute @workgroup_size(1)
fn rb_contact_args_main() {
    rb_color_args[RB_COLOR_ARGS_ALL] = rb_color_groups(rb_color_active());
}

// O começo do passo: todo contato sem cor.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_color_begin_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = rb_color_index(gid3, nwg);
    if (ci >= rb_color_active()) { return; }
    contacts[ci].color = RB_COLOR_NONE;
}

// A disputa de uma rodada: o par sem cor põe a chave dele nos corpos dele (fica a maior).
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_color_claim_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = rb_color_index(gid3, nwg);
    if (ci >= rb_color_active()) { return; }
    if (!rb_color_leader(ci) || contacts[ci].color != RB_COLOR_NONE) { return; }
    let key = rb_color_key(ci);
    atomicMax(&rb_body_claim[collision_contacts[ci].body_a], key);
    let j = rb_color_other(ci);
    if (j != NONE) { atomicMax(&rb_body_claim[j], key); }
}

// O desempate da rodada: os pares que ficaram com a primeira chave nos corpos deles põem a segunda (fica a maior).
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_color_tiebreak_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = rb_color_index(gid3, nwg);
    if (ci >= rb_color_active()) { return; }
    if (!rb_color_leader(ci) || contacts[ci].color != RB_COLOR_NONE) { return; }
    let key = rb_color_key(ci);
    let i = collision_contacts[ci].body_a;
    let j = rb_color_other(ci);
    if (atomicLoad(&rb_body_claim[i]) != key) { return; }
    if (j != NONE && atomicLoad(&rb_body_claim[j]) != key) { return; }
    let second = rb_color_tiebreak(ci);
    atomicMax(&rb_body_tiebreak[i], second);
    if (j != NONE) { atomicMax(&rb_body_tiebreak[j], second); }
}

// O fim da rodada: o par que ficou com os corpos dele (as duas chaves) toma a menor cor livre nos dois.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_color_resolve_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = rb_color_index(gid3, nwg);
    if (ci >= rb_color_active()) { return; }
    if (!rb_color_leader(ci) || contacts[ci].color != RB_COLOR_NONE) { return; }
    let key = rb_color_key(ci);
    let i = collision_contacts[ci].body_a;
    let j = rb_color_other(ci);
    let second = rb_color_tiebreak(ci);
    if (atomicLoad(&rb_body_claim[i]) != key || atomicLoad(&rb_body_tiebreak[i]) != second) { return; }
    if (j != NONE && (atomicLoad(&rb_body_claim[j]) != key || atomicLoad(&rb_body_tiebreak[j]) != second)) { return; }
    // Os dois corpos são só deste par nesta rodada: as marcas deles não mudam por outro.
    var used = atomicLoad(&rb_body_colors[i]);
    if (j != NONE) { used |= atomicLoad(&rb_body_colors[j]); }
    var color = countTrailingZeros(~used);
    if (color >= RB_COLORS) {
        color = RB_COLOR_OVERFLOW;
    } else {
        atomicOr(&rb_body_colors[i], 1u << color);
        if (j != NONE) { atomicOr(&rb_body_colors[j], 1u << color); }
    }
    let count = collision_contacts[ci].count;
    for (var k = 0u; k < count; k++) { contacts[ci + k].color = color; }
}

// A contagem dos pares de cada cor. O par que as rodadas não alcançaram vai para a cor de sobra; os contatos da cor de
// sobra são contados em cada corpo deles (a divisão de massa).
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_color_count_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = rb_color_index(gid3, nwg);
    if (ci >= rb_color_active()) { return; }
    if (!rb_color_leader(ci)) { return; }
    let count = collision_contacts[ci].count;
    var color = contacts[ci].color;
    if (color == RB_COLOR_NONE) {
        color = RB_COLOR_OVERFLOW;
        for (var k = 0u; k < count; k++) { contacts[ci + k].color = color; }
    }
    atomicAdd(&rb_color_state[color], 1u);
    if (color == RB_COLOR_OVERFLOW) {
        atomicAdd(&rb_body_overflow[collision_contacts[ci].body_a], count);
        let j = rb_color_other(ci);
        if (j != NONE) { atomicAdd(&rb_body_overflow[j], count); }
    }
}

// Os intervalos das cores na lista e os argumentos do despacho indireto de cada uma (uma invocação).
@compute @workgroup_size(1)
fn rb_color_ranges_main() {
    var offset = 0u;
    for (var c = 0u; c <= RB_COLORS; c++) {
        let count = atomicLoad(&rb_color_state[c]);
        atomicStore(&rb_color_state[2u * RB_COLOR_SLOTS + c], offset);
        offset += count;
        rb_color_args[c] = rb_color_groups(count);
    }
}

// A lista dos pares por cor: cada par na faixa da cor dele.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_color_scatter_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = rb_color_index(gid3, nwg);
    if (ci >= rb_color_active()) { return; }
    if (!rb_color_leader(ci)) { return; }
    let color = contacts[ci].color;
    let at = atomicLoad(&rb_color_state[2u * RB_COLOR_SLOTS + color]) + atomicAdd(&rb_color_state[RB_COLOR_SLOTS + color], 1u);
    rb_color_order[at] = ci;
}
