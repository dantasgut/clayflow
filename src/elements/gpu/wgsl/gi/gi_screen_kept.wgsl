// Os acertos guardados das sondas de tela (spec 042): cada sonda guarda, dos primeiros `gi.screen.w` raios da última vez
// em que lançou, onde o raio bateu (a instância, a primitiva, as baricêntricas e a distância — nada que dependa da
// luz), a direção e o peso dele e a luz que ele trouxe em cada rebatimento.
// Com uma luz mudando e a cena parada (`gi.counts.z`), a sonda que lança de novo recalcula a luz nesses pontos com as
// luzes de agora e o sorteio de então (`gi_screen_kept_hit_main`, `gi_screen_relight_main`): a diferença para a luz
// guardada é a mudança da irradiância da sonda, que o acúmulo soma ao histórico em vez de encurtá-lo
// (`gi_screen_resolve_main`). Sem isso o histórico curto deixava o ruído de poucos raios na luz rebatida enquanto a luz
// andava. Em todos os rebatimentos: a luz dos seguintes vem do cache nas superfícies, cujas células andam pela mesma
// medida (`gi_cache_kept`) — a diferença dela entre dois quadros é a mudança, não o ruído de uma memória curta.
// Estado entre quadros numa série por páginas do trabalho do `ProbeFlow` (spec 037), uma página por sonda: o carimbo
// (o quadro da série em que a sonda lançou, + 1; 0 sem nada), a época da série das sondas e a origem dos raios; depois
// os raios. Em palavras inteiras (os f32 pelos bits).
// Requer: gi, gi_probe_clock, gi_screen_kept.

/** Palavras do cabeçalho de uma sonda: o carimbo, a época, a origem dos raios (3) e três livres. */
const GI_KEPT_HEAD: u32 = 8u;
/**
 * Palavras de um raio antes da luz: a instância, a primitiva, as baricêntricas (2), a distância (negativa: fora da
 * média; a do escape: sem acerto), a direção octaédrica e o peso. Depois, a luz de cada rebatimento (3 por
 * rebatimento).
 */
const GI_KEPT_RAY: u32 = 7u;

/** Palavras de um raio: o acerto, a direção, o peso e a luz de cada rebatimento. */
fn gi_kept_ray_words() -> u32 {
    return GI_KEPT_RAY + 3u * gi.bounces.x;
}

/** Índice do cabeçalho da sonda `i`. */
fn gi_kept_at(i: u32) -> u32 {
    return i * (GI_KEPT_HEAD + gi.screen.w * gi_kept_ray_words());
}

/** Índice do raio guardado `q` da sonda `i`. */
fn gi_kept_ray_at(i: u32, q: u32) -> u32 {
    return gi_kept_at(i) + GI_KEPT_HEAD + q * gi_kept_ray_words();
}

/** A origem dos raios guardados da sonda `i`. */
fn gi_kept_origin(i: u32) -> vec3f {
    let at = gi_kept_at(i);
    return vec3f(bitcast<f32>(gi_screen_kept[at + 2u]), bitcast<f32>(gi_screen_kept[at + 3u]),
        bitcast<f32>(gi_screen_kept[at + 4u]));
}

/**
 * Os raios guardados da sonda `i` valem para a sonda que lança agora da origem `origin`, a `dist` da câmera? Guardados
 * na última vez dela no rodízio (o sorteio da luz se repete pelo quadro), nesta época da série e do mesmo lugar — até
 * um pixel e meio de desvio (a origem guardada é a que vale para os pontos).
 */
fn gi_kept_valid(i: u32, origin: vec3f, dist: f32) -> bool {
    let at = gi_kept_at(i);
    let stamp = gi_screen_kept[at];
    let period = max(gi.screen1.x, 1u);
    if (stamp == 0u || stamp + period != gi.rays.y + 1u || gi_screen_kept[at + 1u] != gi_probe_clock.x) { return false; }
    let d = gi_kept_origin(i) - origin;
    let reach = 2e-3 * dist;
    return dot(d, d) <= reach * reach;
}

/** Grava o cabeçalho da sonda `i` que lançou no quadro da origem `origin`. */
fn gi_kept_put_probe(i: u32, origin: vec3f) {
    let at = gi_kept_at(i);
    gi_screen_kept[at] = gi.rays.y + 1u;
    gi_screen_kept[at + 1u] = gi_probe_clock.x;
    gi_screen_kept[at + 2u] = bitcast<u32>(origin.x);
    gi_screen_kept[at + 3u] = bitcast<u32>(origin.y);
    gi_screen_kept[at + 4u] = bitcast<u32>(origin.z);
}

/**
 * Grava onde o raio `k` da sonda `i` bateu (só os primeiros `gi.screen.w`): `t` negativo fora da média (a face de trás,
 * o raio que a sonda não lança), o do escape sem acerto.
 */
fn gi_kept_put_hit(i: u32, k: u32, instance: u32, primitive: u32, bary: vec2f, t: f32) {
    if (k >= gi.screen.w) { return; }
    let at = gi_kept_ray_at(i, k);
    gi_screen_kept[at] = instance;
    gi_screen_kept[at + 1u] = primitive;
    gi_screen_kept[at + 2u] = bitcast<u32>(bary.x);
    gi_screen_kept[at + 3u] = bitcast<u32>(bary.y);
    gi_screen_kept[at + 4u] = bitcast<u32>(t);
}

/** A direção (xyz) e o peso (w) do raio guardado em `at`. */
fn gi_kept_ray(at: u32) -> vec4f {
    return vec4f(oct_decode(unpack2x16snorm(gi_screen_kept[at + 5u])), bitcast<f32>(gi_screen_kept[at + 6u]));
}

fn gi_kept_put_ray(at: u32, dir: vec3f, weight: f32) {
    gi_screen_kept[at + 5u] = pack2x16snorm(oct_encode(dir));
    gi_screen_kept[at + 6u] = bitcast<u32>(weight);
}

/** A luz do rebatimento `g` que o raio guardado em `at` trouxe. */
fn gi_kept_light(at: u32, g: u32) -> vec3f {
    let l = at + GI_KEPT_RAY + 3u * g;
    return vec3f(bitcast<f32>(gi_screen_kept[l]), bitcast<f32>(gi_screen_kept[l + 1u]),
        bitcast<f32>(gi_screen_kept[l + 2u]));
}

fn gi_kept_put_light(at: u32, g: u32, light: vec3f) {
    let l = at + GI_KEPT_RAY + 3u * g;
    gi_screen_kept[l] = bitcast<u32>(light.x);
    gi_screen_kept[l + 1u] = bitcast<u32>(light.y);
    gi_screen_kept[l + 2u] = bitcast<u32>(light.z);
}
