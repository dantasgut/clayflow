// Os fins de caminho guardados por pixel (spec 011, a retomada; spec 042, T048): de cada caminho traçado sem sorteio, o
// que não depende das luzes — onde a vaga escapa da cena (a origem e a direção do último trecho), ou o ponto opaco em
// que ela termina (o objeto, o triângulo, o ponto, a normal, a direção de chegada e a largura do cone), e com que peso —,
// a luz dos pontos opacos no traçado e a luz do resto do caminho (os brilhos nas interfaces, os meios). Com a câmera e a
// cena paradas e as luzes mudando, o pixel que não foi traçado no quadro recalcula a luz dos fins guardados com as luzes
// de agora: a dos que escapam na reconstrução (`refraction_chain_upsample_main`), a dos opacos no passe de recálculo
// (`refraction_chain_relight_put_main`: o material na onda, a luz do ponto opaco, a soma no registro) — em vez de
// mostrar a de quadros atrás (a grade de pontos, o pente) ou a média dos representantes em volta (a imagem que vibra
// com a vez do representante).
//
// A memória é por páginas: a tela em ladrilhos de 8 × 8 pixels, e só o ladrilho com pixel traçado recebe uma página (os
// registros dos 64 pixels dele). `refraction_ends` (palavras atômicas): o cabeçalho, a tabela (uma entrada por ladrilho)
// e as páginas. A entrada: a época nos 12 bits de cima e a página + 1 nos 20 de baixo (0: nenhuma; `FULL`: pedida sem
// página livre). Sem páginas livres, a época avança e todas voltam (no máximo a cada `REFRACTION_ENDS_RESET_FRAMES`): o
// pixel sem registro segue pela reconstrução.
// A memória é uma série por páginas do canal 037 (spec 042, T047): a página pedida no quadro é carimbada com a época da
// série (`refraction_end_stamps`, `refraction_end_clock`); a de outra época não vale para quem lê até ser pedida de novo
// (a época própria acima é a das voltas das páginas, a alocação; a da série é a continuidade).
// Requer: refraction, refraction_ends, refraction_end_stamps, refraction_end_clock, octahedral.

/** Palavras do cabeçalho: a época, as páginas dadas, o quadro da última volta das páginas, o bloco do recálculo. */
const REFRACTION_ENDS_HEADER: u32 = 4u;
/** O lado do ladrilho (pixels). */
const REFRACTION_ENDS_TILE: u32 = 8u;
/** Fins guardados por pixel (as vagas da cadeia, `REFRACTION_CHAIN_SLOTS`). */
const REFRACTION_ENDS_SLOTS: u32 = 8u;
/** Palavras de um fim guardado (`RefractionEnd`). */
const REFRACTION_ENDS_END_WORDS: u32 = 9u;
/** Nós de interface com luz direta guardados por pixel (os primeiros do traçado; os seguintes ficam no resto). */
const REFRACTION_ENDS_NODES: u32 = 8u;
/** Palavras de um nó guardado (`RefractionLitNode`). */
const REFRACTION_ENDS_NODE_WORDS: u32 = 12u;
/**
 * Palavras do registro de um pixel: as dos fins, 8 do fecho (a luz que fica, rgb; o quadro + 1 do traçado; a luz que se
 * recalcula, rgb; o pixel), a marca do recálculo, o contador dos nós e os nós.
 */
const REFRACTION_ENDS_WORDS: u32 = 178u;
/** Registros de uma página (os pixels do ladrilho). */
const REFRACTION_ENDS_RECORDS: u32 = 64u;
/** Palavras de uma página. */
const REFRACTION_ENDS_PAGE: u32 = 11392u;
/** A entrada do ladrilho pedido sem página livre (ou com a página a caminho). */
const REFRACTION_ENDS_FULL: u32 = 0xFFFFFu;
/** Quadros entre duas voltas das páginas. */
const REFRACTION_ENDS_RESET_FRAMES: u32 = 64u;

/** Ladrilhos da tela `size`. */
fn refraction_ends_tiles(size: vec2u) -> u32 {
    let t = (size + vec2u(REFRACTION_ENDS_TILE - 1u)) / REFRACTION_ENDS_TILE;
    return t.x * t.y;
}

/** A palavra da entrada do ladrilho do pixel `p`. */
fn refraction_ends_tile(p: vec2u, size: vec2u) -> u32 {
    let across = (size.x + REFRACTION_ENDS_TILE - 1u) / REFRACTION_ENDS_TILE;
    return REFRACTION_ENDS_HEADER + p.x / REFRACTION_ENDS_TILE + (p.y / REFRACTION_ENDS_TILE) * across;
}

/** Páginas que cabem depois da tabela. */
fn refraction_ends_capacity(size: vec2u) -> u32 {
    let used = REFRACTION_ENDS_HEADER + refraction_ends_tiles(size);
    let n = arrayLength(&refraction_ends);
    return min(select(0u, (n - used) / REFRACTION_ENDS_PAGE, n > used), REFRACTION_ENDS_FULL - 1u);
}

fn refraction_ends_epoch() -> u32 {
    return atomicLoad(&refraction_ends[0]) & 0xFFFu;
}

/**
 * A entrada do ladrilho do pixel `p` quando ele tem página na época corrente das voltas (senão 0), para quem escreve no
 * traçado do quadro: a fila do quadro já carimbou a página na época da série (`refraction_ends_claim`).
 */
fn refraction_ends_entry_given(p: vec2u, size: vec2u) -> u32 {
    let e = atomicLoad(&refraction_ends[refraction_ends_tile(p, size)]);
    let page = e & 0xFFFFFu;
    if ((e >> 20u) != refraction_ends_epoch() || page == 0u || page == REFRACTION_ENDS_FULL) { return 0u; }
    return e;
}

/**
 * A entrada do ladrilho do pixel `p` para quem lê: com página na época corrente das voltas e carimbada na da série
 * (senão 0).
 */
fn refraction_ends_entry(p: vec2u, size: vec2u) -> u32 {
    let e = atomicLoad(&refraction_ends[refraction_ends_tile(p, size)]);
    let page = e & 0xFFFFFu;
    if ((e >> 20u) != refraction_ends_epoch() || page == 0u || page == REFRACTION_ENDS_FULL) { return 0u; }
    if (refraction_end_stamps[page - 1u] != refraction_end_clock.x) { return 0u; }
    return e;
}

/** A primeira palavra do registro do pixel `p` na página da entrada `entry` (de `refraction_ends_entry`, não 0). */
fn refraction_ends_at(entry: u32, p: vec2u, size: vec2u) -> u32 {
    let q = p % REFRACTION_ENDS_TILE;
    return REFRACTION_ENDS_HEADER + refraction_ends_tiles(size) + ((entry & 0xFFFFFu) - 1u) * REFRACTION_ENDS_PAGE
        + (q.x + q.y * REFRACTION_ENDS_TILE) * REFRACTION_ENDS_WORDS;
}

/**
 * O pixel `p` no canto do ladrilho dele limpa a entrada de outra época (uma invocação por ladrilho): a página dela já
 * voltou. Pela troca condicional: quem pede a página no mesmo passe (`refraction_ends_claim`) não a perde.
 */
fn refraction_ends_sweep(p: vec2u, size: vec2u) {
    if (any(p % REFRACTION_ENDS_TILE != vec2u(0u))) { return; }
    let t = refraction_ends_tile(p, size);
    let e = atomicLoad(&refraction_ends[t]);
    if (e == 0u || (e >> 20u) == refraction_ends_epoch()) { return; }
    let swept = atomicCompareExchangeWeak(&refraction_ends[t], e, 0u);
}

/**
 * O ladrilho do pixel traçado `p` pede a página dele, se não a tem: um só dos pixels do ladrilho ganha a troca
 * condicional e tira a página da contagem (os outros a acham na entrada depois do passe); sem página livre, a entrada
 * fica `FULL` até a volta das páginas.
 */
fn refraction_ends_claim(p: vec2u, size: vec2u) {
    let t = refraction_ends_tile(p, size);
    let epoch = refraction_ends_epoch();
    let e = atomicLoad(&refraction_ends[t]);
    if ((e >> 20u) == epoch && (e & 0xFFFFFu) != 0u) {
        // A página já dada: carimbada na época da série (depois de uma quebra da série ela volta a valer).
        let given = e & 0xFFFFFu;
        if (given != REFRACTION_ENDS_FULL) { refraction_end_stamps[given - 1u] = refraction_end_clock.x; }
        return;
    }
    if (!atomicCompareExchangeWeak(&refraction_ends[t], e, (epoch << 20u) | REFRACTION_ENDS_FULL).exchanged) { return; }
    let page = atomicAdd(&refraction_ends[1], 1u);
    if (page < refraction_ends_capacity(size)) {
        refraction_end_stamps[page] = refraction_end_clock.x;
        atomicStore(&refraction_ends[t], (epoch << 20u) | (page + 1u));
    }
}

/**
 * Depois dos pedidos do quadro (uma invocação): sem página livre, e passados `REFRACTION_ENDS_RESET_FRAMES` da última
 * volta, a época avança e todas as páginas voltam — os ladrilhos que a câmera deixou para trás soltam as deles.
 */
fn refraction_ends_turn(size: vec2u) {
    let capacity = refraction_ends_capacity(size);
    if (capacity == 0u || atomicLoad(&refraction_ends[1]) < capacity) { return; }
    if (time.frame - atomicLoad(&refraction_ends[2]) < REFRACTION_ENDS_RESET_FRAMES) { return; }
    atomicStore(&refraction_ends[0], (refraction_ends_epoch() + 1u) & 0xFFFu);
    atomicStore(&refraction_ends[1], 0u);
    atomicStore(&refraction_ends[2], time.frame);
}

/**
 * Um fim guardado: o que escapa (`instance` `NONE`: a origem e a direção do último trecho) ou o ponto opaco em que o
 * caminho termina (o objeto e o triângulo do acerto, o ponto, a normal, a direção de chegada, a largura do cone); o peso
 * desde a câmera (0: a vaga sem fim guardado). O ponto em 32 bits; a direção e a normal em octaedro, o peso e a largura
 * em meia precisão.
 */
struct RefractionEnd {
    position: vec3f,
    dir: vec3f,
    weight: vec3f,
    width: f32,
    instance: u32,
    primitive: u32,
    normal: vec3f,
}

/** O fim como fica guardado (o que `refraction_ends_get` devolve): a luz do traçado se calcula com ele. */
fn refraction_ends_stored(e: RefractionEnd) -> RefractionEnd {
    let w = unpack2x16float(pack2x16float(min(e.weight.rg, vec2f(65000.0))));
    let b = unpack2x16float(pack2x16float(vec2f(min(e.weight.b, 65000.0), min(e.width, 65000.0))));
    return RefractionEnd(e.position, oct_unpack(oct_pack(e.dir)), vec3f(w, b.x), b.y, e.instance, e.primitive,
        oct_unpack(oct_pack(e.normal)));
}

/** Guarda o fim `e` na vaga `k` do registro em `at`. */
fn refraction_ends_put(at: u32, k: u32, e: RefractionEnd) {
    let w = at + REFRACTION_ENDS_END_WORDS * k;
    atomicStore(&refraction_ends[w], bitcast<u32>(e.position.x));
    atomicStore(&refraction_ends[w + 1u], bitcast<u32>(e.position.y));
    atomicStore(&refraction_ends[w + 2u], bitcast<u32>(e.position.z));
    atomicStore(&refraction_ends[w + 3u], oct_pack(e.dir));
    atomicStore(&refraction_ends[w + 4u], pack2x16float(min(e.weight.rg, vec2f(65000.0))));
    atomicStore(&refraction_ends[w + 5u], pack2x16float(vec2f(min(e.weight.b, 65000.0), min(e.width, 65000.0))));
    atomicStore(&refraction_ends[w + 6u], e.instance);
    atomicStore(&refraction_ends[w + 7u], e.primitive);
    atomicStore(&refraction_ends[w + 8u], oct_pack(e.normal));
}

/** O fim da vaga `k` do registro em `at`. */
fn refraction_ends_get(at: u32, k: u32) -> RefractionEnd {
    let w = at + REFRACTION_ENDS_END_WORDS * k;
    let position = vec3f(bitcast<f32>(atomicLoad(&refraction_ends[w])), bitcast<f32>(atomicLoad(&refraction_ends[w + 1u])),
        bitcast<f32>(atomicLoad(&refraction_ends[w + 2u])));
    let rg = unpack2x16float(atomicLoad(&refraction_ends[w + 4u]));
    let b = unpack2x16float(atomicLoad(&refraction_ends[w + 5u]));
    return RefractionEnd(position, oct_unpack(atomicLoad(&refraction_ends[w + 3u])), vec3f(rg, b.x), b.y,
        atomicLoad(&refraction_ends[w + 6u]), atomicLoad(&refraction_ends[w + 7u]),
        oct_unpack(atomicLoad(&refraction_ends[w + 8u])));
}

/** A primeira palavra do fecho do registro em `at`. */
fn refraction_ends_tail(at: u32) -> u32 {
    return at + REFRACTION_ENDS_END_WORDS * REFRACTION_ENDS_SLOTS;
}

/**
 * Fecha o registro em `at` do pixel `pixel`: a luz que fica (`rest`: a do caminho menos a dos fins que escapam e a dos
 * opacos), a luz dos fins opacos (`opaque`) e o quadro do traçado.
 */
fn refraction_ends_close(at: u32, rest: vec3f, opaque: vec3f, pixel: u32) {
    let w = refraction_ends_tail(at);
    atomicStore(&refraction_ends[w], bitcast<u32>(rest.r));
    atomicStore(&refraction_ends[w + 1u], bitcast<u32>(rest.g));
    atomicStore(&refraction_ends[w + 2u], bitcast<u32>(rest.b));
    atomicStore(&refraction_ends[w + 3u], time.frame + 1u);
    refraction_ends_set_opaque(at, opaque);
    atomicStore(&refraction_ends[w + 7u], pixel);
}

/** A luz dos fins opacos do registro em `at`, recalculada (`refraction_chain_relight_gather_main`). */
fn refraction_ends_set_opaque(at: u32, opaque: vec3f) {
    let w = refraction_ends_tail(at);
    atomicStore(&refraction_ends[w + 4u], bitcast<u32>(opaque.r));
    atomicStore(&refraction_ends[w + 5u], bitcast<u32>(opaque.g));
    atomicStore(&refraction_ends[w + 6u], bitcast<u32>(opaque.b));
}

/** A luz que fica do registro em `at`. */
fn refraction_ends_rest(at: u32) -> vec3f {
    let w = refraction_ends_tail(at);
    return vec3f(bitcast<f32>(atomicLoad(&refraction_ends[w])), bitcast<f32>(atomicLoad(&refraction_ends[w + 1u])),
        bitcast<f32>(atomicLoad(&refraction_ends[w + 2u])));
}

/** A luz dos fins opacos do registro em `at` (a do traçado, ou a do último recálculo). */
fn refraction_ends_opaque(at: u32) -> vec3f {
    let w = refraction_ends_tail(at) + 4u;
    return vec3f(bitcast<f32>(atomicLoad(&refraction_ends[w])), bitcast<f32>(atomicLoad(&refraction_ends[w + 1u])),
        bitcast<f32>(atomicLoad(&refraction_ends[w + 2u])));
}

/**
 * Um nó de interface com luz direta (spec 042, T048): onde as fontes com tamanho deixam luz no caminho (o brilho nas
 * facetas, `refraction_direct_sources`) — o ponto, as normais geométrica e de sombreamento, a direção de quem vê, a
 * rugosidade, o ângulo sólido do lobo, os índices dos dois lados, o peso desde a câmera e a vaga do caminho; e a luz que
 * ele deu no traçado (com o peso). Peso 0: o nó fora da conta (o caminho dele passou por um sorteio).
 */
struct RefractionLitNode {
    p: vec3f,
    nf: vec3f,
    ns: vec3f,
    v: vec3f,
    alpha: f32,
    lobe: f32,
    ior_before: f32,
    ior_next: f32,
    weight: vec3f,
    slot: u32,
    light: vec3f,
}

/**
 * A marca do recálculo do registro em `at`: o quadro + 1 em que ele foi escolhido para recalcular
 * (`refraction_chain_relight_mark_main`).
 */
fn refraction_ends_mark_at(at: u32) -> u32 {
    return refraction_ends_tail(at) + 8u;
}

/** A palavra do contador dos nós do registro em `at`. */
fn refraction_ends_node_counter(at: u32) -> u32 {
    return refraction_ends_tail(at) + 9u;
}

/** Os nós do registro em `at` voltam a zero (o pixel começa a ser traçado). */
fn refraction_ends_nodes_begin(at: u32) {
    atomicStore(&refraction_ends[refraction_ends_node_counter(at)], 0u);
}

/** Os nós guardados no registro em `at`. */
fn refraction_ends_node_count(at: u32) -> u32 {
    return min(atomicLoad(&refraction_ends[refraction_ends_node_counter(at)]), REFRACTION_ENDS_NODES);
}

/** A primeira palavra do nó `m` do registro em `at`. */
fn refraction_ends_node_at(at: u32, m: u32) -> u32 {
    return refraction_ends_node_counter(at) + 1u + REFRACTION_ENDS_NODE_WORDS * m;
}

/** Guarda o nó `n` no registro em `at`, se cabe (senão a luz dele fica no resto). */
fn refraction_ends_node_add(at: u32, n: RefractionLitNode) -> bool {
    let m = atomicAdd(&refraction_ends[refraction_ends_node_counter(at)], 1u);
    if (m >= REFRACTION_ENDS_NODES) { return false; }
    let w = refraction_ends_node_at(at, m);
    atomicStore(&refraction_ends[w], bitcast<u32>(n.p.x));
    atomicStore(&refraction_ends[w + 1u], bitcast<u32>(n.p.y));
    atomicStore(&refraction_ends[w + 2u], bitcast<u32>(n.p.z));
    atomicStore(&refraction_ends[w + 3u], oct_pack(n.nf));
    atomicStore(&refraction_ends[w + 4u], oct_pack(n.ns));
    atomicStore(&refraction_ends[w + 5u], oct_pack(n.v));
    atomicStore(&refraction_ends[w + 6u], pack2x16float(vec2f(n.alpha, min(n.lobe, 65000.0))));
    atomicStore(&refraction_ends[w + 7u], pack2x16float(vec2f(n.ior_before, n.ior_next)));
    atomicStore(&refraction_ends[w + 8u], pack2x16float(min(n.weight.rg, vec2f(65000.0))));
    atomicStore(&refraction_ends[w + 9u], pack2x16float(vec2f(min(n.weight.b, 65000.0), f32(n.slot))));
    atomicStore(&refraction_ends[w + 10u], pack2x16float(min(n.light.rg, vec2f(65000.0))));
    atomicStore(&refraction_ends[w + 11u], pack2x16float(vec2f(min(n.light.b, 65000.0), 0.0)));
    return true;
}

/** O nó `m` do registro em `at`. */
fn refraction_ends_node_get(at: u32, m: u32) -> RefractionLitNode {
    let w = refraction_ends_node_at(at, m);
    let p = vec3f(bitcast<f32>(atomicLoad(&refraction_ends[w])), bitcast<f32>(atomicLoad(&refraction_ends[w + 1u])),
        bitcast<f32>(atomicLoad(&refraction_ends[w + 2u])));
    let al = unpack2x16float(atomicLoad(&refraction_ends[w + 6u]));
    let ior = unpack2x16float(atomicLoad(&refraction_ends[w + 7u]));
    let wrg = unpack2x16float(atomicLoad(&refraction_ends[w + 8u]));
    let wb = unpack2x16float(atomicLoad(&refraction_ends[w + 9u]));
    let lrg = unpack2x16float(atomicLoad(&refraction_ends[w + 10u]));
    let lb = unpack2x16float(atomicLoad(&refraction_ends[w + 11u]));
    return RefractionLitNode(p, oct_unpack(atomicLoad(&refraction_ends[w + 3u])),
        oct_unpack(atomicLoad(&refraction_ends[w + 4u])), oct_unpack(atomicLoad(&refraction_ends[w + 5u])), al.x, al.y,
        ior.x, ior.y, vec3f(wrg, wb.x), u32(round(wb.y)), vec3f(lrg, lb.x));
}

/** Tira o nó `m` do registro em `at` da conta (peso 0). */
fn refraction_ends_node_drop(at: u32, m: u32) {
    let w = refraction_ends_node_at(at, m);
    atomicStore(&refraction_ends[w + 8u], 0u);
    atomicStore(&refraction_ends[w + 9u], 0u);
}

/** O quadro + 1 do traçado do registro em `at` (o do carimbo do pixel quando o registro é o dele). */
fn refraction_ends_tag(at: u32) -> u32 {
    return atomicLoad(&refraction_ends[refraction_ends_tail(at) + 3u]);
}

/** O pixel (o índice na tela) do registro em `at`. */
fn refraction_ends_pixel(at: u32) -> u32 {
    return atomicLoad(&refraction_ends[refraction_ends_tail(at) + 7u]);
}
