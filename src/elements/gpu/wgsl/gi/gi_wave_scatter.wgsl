// O espalhamento dos meios participantes nos raios da iluminação global (spec 034, T058): a névoa tira luz do que o raio
// traz (a transmitância) e devolve a que espalha no trecho — a das fontes (amostras em pontos sorteados do
// trecho, estratificados: o acerto grava o trecho, a luz direta da onda soma as fontes com sombra e fase) e a do campo de
// luz em volta. Sem isso a névoa só escurecia o que as sondas veem: as paredes de um cômodo enevoado perdiam metade da
// luz rebatida e as quinas sumiam (medido contra o traçador de caminhos com o meio).
// Requer: gi, gi_common, gi_wave_scatter.

/**
 * Grava o trecho do raio `w` da onda para o espalhamento dos meios (spec 034, T058): a origem, a direção e o comprimento
 * — a luz direta da onda (`gi_wave_direct_main`) sorteia os pontos nele e soma as fontes. `seg` ≤ 0: nada espalha (a
 * face de trás, a sonda fora da vez).
 */
fn gi_wave_scatter_put(w: u32, origin: vec3f, dir: vec3f, seg: f32) {
    gi_wave_scatter[GI_WAVE_SCATTER_WORDS * w] = vec4f(origin, bitcast<f32>(pack2x16snorm(oct_encode(dir))));
    gi_wave_scatter[GI_WAVE_SCATTER_WORDS * w + 1u] = vec4f(seg, 0.0, 0.0, 0.0);
    gi_wave_scatter[GI_WAVE_SCATTER_WORDS * w + 2u] = vec4f(0.0);
}

/**
 * O sorteio da luz do raio `w` pela semente `seed` de quem o lançou (24 bits, nunca 0), em vez da do índice dele na
 * onda no quadro: o raio de uma célula do cache, que muda de índice a cada quadro e cujo acerto guardado é recalculado
 * com o sorteio do quadro em que foi lançado (`gi_cache_kept`). Depois de `gi_wave_scatter_put`.
 */
fn gi_wave_scatter_seed(w: u32, seed: u32) {
    gi_wave_scatter[GI_WAVE_SCATTER_WORDS * w + 2u] = vec4f(f32(1u + (seed & 0xFFFFFEu)), 0.0, 0.0, 0.0);
}

/**
 * A origem do raio `w` junta a luz de uma superfície de normal `n` (uma sonda de tela, uma célula do cache; spec 042,
 * R9): a luz direta da onda soma nela a das superfícies emissoras, por pontos sorteados com raio de sombra
 * (`emitter_irradiance`) — e a emissão no acerto do raio numa instância de material que pode emitir (`emitter`, a
 * instância; `NONE`: outra) leva só a parte que não cabe aos pontos (`emitter_sampled_weight`: as duas somam a luz
 * uma vez). Em `w` do registro: 1, ou 2 + a instância emissora atingida. Depois de `gi_wave_scatter_put`.
 */
fn gi_wave_scatter_gather(w: u32, n: vec3f, emitter: u32) {
    let seg = gi_wave_scatter[GI_WAVE_SCATTER_WORDS * w + 1u].x;
    let o = oct_encode(n);
    var mark = 1.0;
    if (emitter != NONE) { mark = 2.0 + f32(emitter); }
    gi_wave_scatter[GI_WAVE_SCATTER_WORDS * w + 1u] = vec4f(seg, o.x, o.y, mark);
}

/**
 * O raio `w` é um acerto guardado recalculado (`gi_screen_kept`, `gi_cache_kept`): a origem dele já juntou a luz das superfícies
 * emissoras no quadro em que foi lançado, então aqui nada se junta — só a emissão no acerto leva a mesma parte de
 * então (a marca negativa em `w` do registro). Depois de `gi_wave_scatter_put`.
 */
fn gi_wave_scatter_kept(w: u32, n: vec3f, emitter: u32) {
    if (emitter == NONE) { return; }
    let seg = gi_wave_scatter[GI_WAVE_SCATTER_WORDS * w + 1u].x;
    let o = oct_encode(n);
    gi_wave_scatter[GI_WAVE_SCATTER_WORDS * w + 1u] = vec4f(seg, o.x, o.y, -(2.0 + f32(emitter)));
}

/** O registro `w` da onda é um ponto de uma superfície emissora (`emitters_build`): sem trecho, sem origem que junta. */
fn emitter_points_begin(w: u32) {
    gi_wave_scatter_put(w, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 0.0);
}

/**
 * A luz de um raio que atravessou os meios (T058): a do fim dele pela transmitância, a parte espalhada dela que o meio
 * devolve para o raio (o campo de luz em volta, aproximado pela do próprio raio: (1 − T) · albedo) e a das fontes
 * espalhada no trecho (`scatter`, da luz direta da onda).
 */
fn gi_through(l: vec3f, through: vec3f, scatter: vec4f) -> vec3f {
    return l * (through + (vec3f(1.0) - through) * scatter.w) + scatter.rgb;
}

