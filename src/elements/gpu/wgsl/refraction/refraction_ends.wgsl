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
// Requer: refraction, refraction_ends, octahedral.

/** Palavras do cabeçalho: a época, as páginas dadas, o quadro da última volta das páginas, o bloco do recálculo. */
const REFRACTION_ENDS_HEADER: u32 = 4u;
/** O lado do ladrilho (pixels). */
const REFRACTION_ENDS_TILE: u32 = 8u;
/** Fins guardados por pixel (as vagas da cadeia, `REFRACTION_CHAIN_SLOTS`). */
const REFRACTION_ENDS_SLOTS: u32 = 8u;
/** Palavras de um fim guardado (`RefractionEnd`). */
const REFRACTION_ENDS_END_WORDS: u32 = 9u;
/**
 * Palavras do registro de um pixel: as dos fins e 8 do fecho (a luz que fica, rgb; o quadro + 1 do traçado; a luz dos
 * fins opacos, rgb; o pixel).
 */
const REFRACTION_ENDS_WORDS: u32 = 80u;
/** Registros de uma página (os pixels do ladrilho). */
const REFRACTION_ENDS_RECORDS: u32 = 64u;
/** Palavras de uma página. */
const REFRACTION_ENDS_PAGE: u32 = 5120u;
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

/** A entrada do ladrilho do pixel `p` quando ele tem página na época corrente (senão 0). */
fn refraction_ends_entry(p: vec2u, size: vec2u) -> u32 {
    let e = atomicLoad(&refraction_ends[refraction_ends_tile(p, size)]);
    let page = e & 0xFFFFFu;
    if ((e >> 20u) != refraction_ends_epoch() || page == 0u || page == REFRACTION_ENDS_FULL) { return 0u; }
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
    if ((e >> 20u) == epoch && (e & 0xFFFFFu) != 0u) { return; }
    if (!atomicCompareExchangeWeak(&refraction_ends[t], e, (epoch << 20u) | REFRACTION_ENDS_FULL).exchanged) { return; }
    let page = atomicAdd(&refraction_ends[1], 1u);
    if (page < refraction_ends_capacity(size)) { atomicStore(&refraction_ends[t], (epoch << 20u) | (page + 1u)); }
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

/** O quadro + 1 do traçado do registro em `at` (o do carimbo do pixel quando o registro é o dele). */
fn refraction_ends_tag(at: u32) -> u32 {
    return atomicLoad(&refraction_ends[refraction_ends_tail(at) + 3u]);
}

/** O pixel (o índice na tela) do registro em `at`. */
fn refraction_ends_pixel(at: u32) -> u32 {
    return atomicLoad(&refraction_ends[refraction_ends_tail(at) + 7u]);
}
