// Acúmulo das sondas de tela (spec 033, R2 adendo). Por sonda e geração de rebatimento: a irradiância do quadro (dos
// raios) misturada ao histórico no mesmo ponto (`gi_screen_history_taps`: as sondas do quadro anterior em volta da projeção,
// no mesmo plano e com a mesma normal; sem nenhuma, o acúmulo recomeça) pela histerese adaptativa (`gi_response`: a do acúmulo, `gi.screenSize.w`,
// parado; a de resposta quando a luz muda de verdade). Com uma luz mudando e a cena parada, a sonda que mediu a mudança
// da irradiância nos acertos guardados (spec 042, `gi_screen_relight_main`) soma-a ao histórico e segue acumulando: o
// histórico acompanha a luz sem ser encurtado. A mudança somada é a média da medida da sonda e das vizinhas na mesma
// superfície (`gi_screen_shift_near`).
// Escreve a textura das sondas que o desenho lê, a fatia do quadro do histórico (o canal temporal, spec 037: o quadro
// seguinte a lê como a anterior) e a semente do filtro à-trous (a última geração — todos os rebatimentos — e a
// variância), que escreve a irradiância do desenho. As sondas extras (spec 034, T058) vão no texel fino delas; a sonda de
// cada ladrilho copia o mapa fino para o histórico e esvazia nas texturas as posições finas dele sem sonda extra.
// Requer: WORKGROUP_SIZE, gi, gi_screen_common, gi_screen_reproject, gi_response, cameras, gi_screen_history,
// gi_screen_work, gi_screen_probe_out, gi_screen_irradiance_out, gi_screen_filter, gi_screen_filter_step, color.

/** O texel das texturas do desenho da sonda `i`: o do ladrilho na grade fina, o fino da sonda extra. */
fn gi_screen_probe_texel(i: u32) -> vec2u {
    if (i < gi_screen_count()) { return vec2u(i % gi.screen.x, i / gi.screen.x) * gi_screen_refine(); }
    return vec2u(gi_screen_work[gi_screen_meta_at(i - gi_screen_count())].xy);
}

/**
 * A sonda do quadro no texel fino `t` pelo mapa fino do histórico do quadro (o acúmulo já o copiou): a do ladrilho no
 * texel par, a extra nos outros; NONE sem.
 */
fn gi_screen_current_fine_probe(t: vec2u) -> u32 {
    let tile = t / 2u;
    if (any(tile >= gi.screen.xy)) { return NONE; }
    let index = tile.x + tile.y * gi.screen.x;
    if (((t.x | t.y) & 1u) == 0u) { return index; }
    let slot = u32(gi_screen_history[gi_screen_history_map_at(index)][gi_screen_fine_slot(t)]);
    if (slot == 0u) { return NONE; }
    return gi_screen_count() + slot - 1u;
}

/** Ladrilhos para cada lado na média da mudança medida (5 × 5 sondas). */
const GI_SHIFT_REACH: i32 = 2;
const GI_SHIFT_TAPS: u32 = 25u;

/** As sondas na média da mudança medida de uma sonda e o peso de cada uma (0: fora). */
struct GiShiftNear {
    at: array<u32, GI_SHIFT_TAPS>,
    w: array<f32, GI_SHIFT_TAPS>,
}

/**
 * As sondas cuja mudança medida entra na da sonda `i` (posição e distância `probe`, normal `n`; spec 042): ela e as dos
 * ladrilhos em volta que lançaram no quadro e mediram, pesadas pelo plano e pela normal, como no filtro à-trous. A
 * medida de uma sonda sai de poucos raios, e um ponto que entra ou sai da sombra pesa muito nela; a mudança da luz
 * rebatida varia devagar na superfície, e a média das vizinhas tira esse ruído antes de ele entrar no histórico (medido
 * no `lights-turning`: o ruído por pixel contra a cena parada de 7,7 % para 6,5 %). A sonda extra fica com a dela.
 */
fn gi_screen_shift_near(i: u32, probe: vec4f, n: vec3f) -> GiShiftNear {
    var near: GiShiftNear;
    let own = u32(GI_SHIFT_REACH) * (2u * u32(GI_SHIFT_REACH) + 2u);
    near.at[own] = i;
    near.w[own] = 1.0;
    if (i >= gi_screen_count()) { return near; }
    let center = vec2i(i32(i % gi.screen.x), i32(i / gi.screen.x));
    let tolerance = 0.01 + probe.w * 0.01;
    for (var o = 0u; o < GI_SHIFT_TAPS; o++) {
        if (o == own) { continue; }
        let side = 2u * u32(GI_SHIFT_REACH) + 1u;
        let t = center + vec2i(i32(o % side), i32(o / side)) - vec2i(GI_SHIFT_REACH);
        if (any(t < vec2i(0)) || any(t >= vec2i(gi.screen.xy))) { continue; }
        let j = u32(t.x) + u32(t.y) * gi.screen.x;
        let q = gi_screen_work[gi_screen_probe_at(j)];
        // Só a que lançou no quadro e mediu.
        if (q.w <= 0.0 || gi_screen_work[gi_screen_fresh_at(j, 0u)].w < 0.0
            || gi_screen_work[gi_screen_shift_at(j, 0u)].w <= 0.0) { continue; }
        let qn = gi_screen_work[gi_screen_probe_at(j) + 1u].xyz;
        near.at[o] = j;
        near.w[o] = max(0.0, 1.0 - abs(dot(q.xyz - probe.xyz, n)) / tolerance) * smoothstep(0.9, 0.98, dot(qn, n));
    }
    return near;
}

/** A mudança medida da geração `g` na média das sondas de `near`. */
fn gi_screen_shift(near: GiShiftNear, g: u32) -> vec3f {
    var sum = vec3f(0.0);
    var wsum = 0.0;
    for (var o = 0u; o < GI_SHIFT_TAPS; o++) {
        let w = near.w[o];
        if (w <= 0.0) { continue; }
        sum += gi_screen_work[gi_screen_shift_at(near.at[o], g)].rgb * w;
        wsum += w;
    }
    return sum / max(wsum, 1e-6);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_screen_resolve_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= gi_screen_total()) { return; }
    let count = gi_screen_count();
    let bounces = gi.bounces.x;
    let out = gi_screen_history_at(i);
    let probe = gi_screen_work[gi_screen_probe_at(i)];
    // A sonda do ladrilho: o mapa fino para o histórico e as posições finas sem sonda extra vazias nas texturas.
    if (i < count && gi_screen_refine() == 2u) {
        let map = vec4f(gi_screen_work[gi_screen_map_at(i, 0u)].x, gi_screen_work[gi_screen_map_at(i, 1u)].x,
            gi_screen_work[gi_screen_map_at(i, 2u)].x, 0.0);
        gi_screen_history[gi_screen_history_map_at(i)] = map;
        let tile = vec2u(i % gi.screen.x, i / gi.screen.x);
        for (var k = 0u; k < 3u; k++) {
            let t = 2u * tile + gi_screen_fine_offset(k);
            if (map[k] == 0.0 && gi_screen_fine_inside(vec2i(t))) {
                textureStore(gi_screen_probe_out, t, vec4f(0.0));
            }
        }
    }
    if (probe.w <= 0.0) {
        for (var k = 0u; k < gi_screen_history_stride(); k++) { gi_screen_history[out + k] = vec4f(0.0); }
        gi_screen_filter[i] = vec4f(0.0);
        // A vaga vazia não tem texel (a posição fina dela, se houve, o ladrilho esvaziou).
        if (i < count) {
            let texel = gi_screen_probe_texel(i);
            textureStore(gi_screen_probe_out, texel, vec4f(0.0));
            textureStore(gi_screen_irradiance_out, texel, vec4f(0.0));
        }
        return;
    }
    let n = gi_screen_work[gi_screen_probe_at(i) + 1u].xyz;
    let taps = gi_screen_history_taps(probe.xyz, n);
    let found = gi_screen_history_found(taps);
    var state = vec4f(0.0);
    if (found) {
        // O estado da resposta da sonda anterior mais pesada (a contagem não se mistura entre sondas).
        var best = 0u;
        for (var o = 1u; o < 4u; o++) { if (taps.w[o] > taps.w[best]) { best = o; } }
        state = gi_screen_history_previous[taps.at[best] + 2u];
    }
    // A histerese pelo maior canal de todos os rebatimentos (a última geração), a mesma para todas as gerações.
    // Fora da vez no rodízio (sem raios no quadro): o histórico reprojetado, sem mistura e com o estado como estava.
    let inherit = found && gi_screen_work[gi_screen_fresh_at(i, 0u)].w < 0.0;
    let last = gi_screen_work[gi_screen_fresh_at(i, bounces - 1u)].rgb;
    // A mudança medida nos acertos guardados (spec 042): o histórico e as médias da resposta andam com ela, e a luz que
    // mudou não encurta o acúmulo.
    var shifted = false;
    if (gi.counts.z != 0u && found && !inherit) { shifted = gi_screen_work[gi_screen_shift_at(i, 0u)].w > 0.0; }
    var near: GiShiftNear;
    if (shifted) {
        near = gi_screen_shift_near(i, probe, n);
        let before = gi_screen_history_gather(taps, GI_SCREEN_HISTORY_GENERATIONS + bounces - 1u).rgb;
        let after = max(before + gi_screen_shift(near, bounces - 1u), vec3f(0.0));
        let moved = gi_response_value(after) - gi_response_value(before);
        // A contagem dos quadros fica no teto da memória desse regime (`GI_RESPONSE_SHIFTED`): a histerese e o ruído
        // estimado da sonda (o filtro) saem dela.
        state = vec4f(max(state.x + moved, 0.0), max(state.y + moved, 0.0), state.z,
            min(state.w, GI_RESPONSE_SHIFTED / (1.0 - GI_RESPONSE_SHIFTED)));
    }
    var response = GiResponse(1.0, state);
    if (!inherit) { response = gi_response(state, gi_response_value(last), gi.screenSize.w,
        gi.bounces.z > 0u && !shifted, GI_RESPONSE_HOLD_SCREEN); }
    var e = vec3f(0.0);
    for (var g = 0u; g < bounces; g++) {
        let fresh = gi_screen_work[gi_screen_fresh_at(i, g)].rgb;
        var history = fresh;
        if (found) { history = gi_screen_history_gather(taps, GI_SCREEN_HISTORY_GENERATIONS + g).rgb; }
        // Com a mudança medida, o histórico de cada geração anda com a dela e segue acumulando.
        if (shifted) { history = max(history + gi_screen_shift(near, g), vec3f(0.0)); }
        e = temporal_hysteresis(vec4f(fresh, 0.0), vec4f(history, 0.0), response.h).rgb;
        gi_screen_history[out + GI_SCREEN_HISTORY_GENERATIONS + g] = vec4f(e, 0.0);
    }
    gi_screen_history[out] = probe;
    // No `w` da normal, se o ladrilho tem sondas extras (a leitura do histórico consulta então a grade fina).
    var has_extra = false;
    if (i < count && gi_screen_refine() == 2u) {
        has_extra = gi_screen_work[gi_screen_map_at(i, 0u)].x + gi_screen_work[gi_screen_map_at(i, 1u)].x
            + gi_screen_work[gi_screen_map_at(i, 2u)].x > 0.0;
    }
    gi_screen_history[out + 1u] = vec4f(n, select(0.0, 1.0, has_extra));
    gi_screen_history[out + 2u] = response.state;
    // A semente do filtro (T054): todos os rebatimentos e a variância da média acumulada (o desvio relativo estimado da
    // sonda na luminância dela).
    let sd = gi_screen_noise(response.state) * luminance(e);
    gi_screen_filter[i] = vec4f(e, sd * sd);
    // A posição e, no w, a normal empacotada (> 0: há superfície).
    textureStore(gi_screen_probe_out, gi_screen_probe_texel(i), vec4f(probe.xyz, gi_normal_pack(n)));
}

/**
 * Desvio relativo estimado da média acumulada de uma sonda (o ruído dos raios reduzido pelos quadros acumulados):
 * σ · √((1 − h)/(1 + h)) com a histerese em que a sonda está.
 */
fn gi_screen_noise(state: vec4f) -> f32 {
    // Nos quadros de resposta (contagem negativa), a histerese de resposta.
    let h = select(min(state.w / (state.w + 1.0), gi_response_cap(state.z, gi.screenSize.w)), GI_RESPONSE_HYSTERESIS,
        state.w < 0.0);
    return sqrt(max(state.z * (1.0 - h) / (1.0 + h), 0.0));
}

/** Pesos do núcleo B3 do à-trous por distância em passos (0, 1, 2). */
const GI_ATROUS_KERNEL = array<f32, 3>(0.375, 0.25, 0.0625);
/** Desvios da luminância (pela variância da sonda) acima dos quais a vizinha não pesa (SVGF). */
const GI_ATROUS_LUMA: f32 = 4.0;
/** Teto do desvio da luminância, como fração da luminância da sonda. */
const GI_ATROUS_RELATIVE: f32 = 0.05;

/**
 * Filtro à-trous das sondas de tela guiado pela variância (spec 034, T054; SVGF, Schied et al. 2017), um passe por
 * despacho: as 5 × 5 vizinhas a `passo` ladrilhos (1, 2 e 4 nos três passes: o alcance de 17 ladrilhos — as manchas do
 * acúmulo são de 2 a 3), pesadas pelo núcleo B3, pelo plano, pela normal e pela luminância relativa ao desvio da sonda —
 * a convergida (variância perto de zero) fica como está (a luz de perto), a ruidosa é suavizada; a variância segue
 * pelos quadrados dos pesos. Ida e volta numa metade de `gi_screen_filter` cada (`gi_screen_filter_step`: o passo, a
 * metade lida, a escrita e se é o último, que escreve a textura do desenho); o acúmulo semeia a primeira metade.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_screen_filter_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let total = gi_screen_total();
    if (i >= total) { return; }
    let extra = i >= gi_screen_count();
    let step = i32(gi_screen_filter_step.step.x);
    let src = gi_screen_filter_step.step.y * total;
    let dst = gi_screen_filter_step.step.z * total;
    let last = gi_screen_filter_step.step.w == 1u;
    // A fatia do quadro do histórico (o acúmulo acabou de escrevê-la): a posição e a normal das sondas.
    let at = gi_screen_history_at(i);
    let probe = gi_screen_history[at];
    if (probe.w <= 0.0) {
        gi_screen_filter[dst + i] = vec4f(0.0);
        if (last && !extra) { textureStore(gi_screen_irradiance_out, gi_screen_probe_texel(i), vec4f(0.0)); }
        return;
    }
    // As vizinhas: as dos ladrilhos em volta do ladrilho; as da grade fina (dos ladrilhos e extras) em volta da extra.
    var center = vec2i(i32(i % gi.screen.x), i32(i / gi.screen.x));
    if (extra) { center = vec2i(gi_screen_probe_texel(i)); }
    let n = gi_screen_history[at + 1u].xyz;
    let c = gi_screen_filter[src + i];
    let lc = luminance(c.rgb);
    let sigma = GI_ATROUS_LUMA * sqrt(max(c.w, 0.0)) + 1e-3 * lc + 1e-8;
    // O desvio limitado a uma fração da luminância da sonda: com a variância da média recém-recomeçada (a luz mudou),
    // sem o limite o filtro levaria a luz do lugar que mudou para os vizinhos que não mudaram e a resposta atrasaria.
    let pair = min(sigma, GI_ATROUS_RELATIVE * lc + 1e-8);
    let tolerance = 0.01 + probe.w * 0.01;
    let kc = GI_ATROUS_KERNEL[0] * GI_ATROUS_KERNEL[0];
    var sum = c.rgb * kc;
    var vsum = max(c.w, 0.0) * kc * kc;
    var wsum = kc;
    for (var o = 0u; o < 25u; o++) {
        let d = vec2i(i32(o % 5u) - 2, i32(o / 5u) - 2);
        if (all(d == vec2i(0))) { continue; }
        let t = center + d * step;
        var j = NONE;
        if (extra) {
            if (gi_screen_fine_inside(t)) { j = gi_screen_current_fine_probe(vec2u(t)); }
        } else if (all(t >= vec2i(0)) && all(t < vec2i(gi.screen.xy))) {
            j = u32(t.x) + u32(t.y) * gi.screen.x;
        }
        if (j == NONE) { continue; }
        let hq = gi_screen_history_at(j);
        let q = gi_screen_history[hq];
        if (q.w <= 0.0) { continue; }
        let qn = gi_screen_history[hq + 1u].xyz;
        let s = gi_screen_filter[src + j];
        let plane = abs(dot(q.xyz - probe.xyz, n));
        let w = GI_ATROUS_KERNEL[abs(d.x)] * GI_ATROUS_KERNEL[abs(d.y)] * max(0.0, 1.0 - plane / tolerance)
            * smoothstep(0.9, 0.98, dot(qn, n)) * exp(-abs(luminance(s.rgb) - lc) / pair);
        sum += s.rgb * w;
        vsum += max(s.w, 0.0) * w * w;
        wsum += w;
    }
    let out = vec4f(sum / wsum, vsum / (wsum * wsum));
    gi_screen_filter[dst + i] = out;
    if (last) {
        // No alfa da sonda do ladrilho, 2 quando o ladrilho tem sondas extras (o desenho lê então a grade fina).
        var flag = 1.0;
        if (!extra && gi_screen_refine() == 2u) {
            let map = gi_screen_history[gi_screen_history_map_at(i)];
            flag = select(1.0, 2.0, map.x + map.y + map.z > 0.0);
        }
        textureStore(gi_screen_irradiance_out, gi_screen_probe_texel(i), vec4f(out.rgb, flag));
    }
}
