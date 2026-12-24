// Raios das sondas de tela (spec 033, R2 adendo), uma invocação por raio: a direção e o peso da amostragem mista
// (cosseno + guia pela sonda do mundo, MIS — `gi_screen_guide_main`, spec 034 T051) e, por geração de rebatimento g, a radiância que volta — no
// acerto, a luz direta com raio de sombra e a emissão (g = 0: o primeiro rebatimento, exato perto da superfície) mais,
// de g ≥ 1, a luz rebatida pela irradiância da geração g − 1 no ponto atingido: a do cache de irradiância nas
// superfícies (`gi_cache`, spec 034 T059), no próprio ponto, visível ou não; sem acúmulo ainda na célula, a das sondas
// de tela do quadro anterior onde o ponto se vê (`gi_screen_history_taps`) e a das sondas do mundo no resto. Raio que
// escapa: o ambiente da cena em todas as gerações. Face de trás (a sonda colada a uma superfície que a corta): fora da
// soma e da contagem (spec 034, T048) — a média é a dos raios que veem a cena. Grava E_g = média de L · peso (o peso é
// cos / pdf: π com cosseno puro).
// O cache também nos pontos que se veem: o histórico das sondas de tela num acerto é a média das 2 × 2 sondas em volta
// da projeção, até meio ladrilho dele — com o ladrilho de 8 px, na base das paredes (onde os raios do chão batem e a luz
// muda depressa), a sonda do ladrilho fica longe do acerto: na caixa de Cornell média, o chão saía 8 % abaixo da
// referência; pelo cache, 1 %.
// O material no ponto atingido é avaliado fora do traçado (spec 039): `gi_screen_hit_main` grava o acerto na onda e
// `gi_screen_trace_main` lê o fechamento dela e a luz direta no acerto (`gi_wave_direct_main`, spec 034 T078).
// Os acertos guardados (spec 042, `gi_screen_kept`): o acerto e a luz dos primeiros raios de cada sonda ficam guardados;
// com uma luz ou a cena mudando, `gi_screen_kept_hit_main` põe os da última vez de volta na onda (sem traçar, ou
// lançados de novo com a cena mudando) e
// `gi_screen_relight_main` grava, por sonda, a luz de agora neles menos a guardada — a mudança da irradiância de cada
// geração.
// Requer: WORKGROUP_SIZE, NONE, gi, gi_common, gi_screen_common, gi_screen_reproject, ray_scene, ray_hit, ray_wave,
// gi_shade, closure_eval, scene_environment, gi_screen_work, gi_wave_light_read, random,
// gi_wave_scatter_sample, gi_surface_cache, gi_screen_kept.

/** Direção (xyz) e peso (w: cos / pdf) do raio `k` da sonda `i` (o par gravado por `gi_screen_guide_main`). */
fn gi_screen_ray_record(i: u32, k: u32) -> vec4f {
    let pair = gi_screen_work[gi_screen_ray_at(i, k)];
    let c = select(pair.xy, pair.zw, (k & 1u) == 1u);
    return vec4f(oct_decode(unpack2x16snorm(bitcast<u32>(c.x))), c.y);
}

/** Gerações no máximo (os rebatimentos da `GlobalIllumination`). */
const GI_SCREEN_MAX_BOUNCES: u32 = 8u;

/**
 * A luz rebatida num acerto (spec 034, T059): a célula do cache de irradiância nas superfícies no ponto (criada se falta
 * e marcada como usada; NONE no translúcido — o verso é outra leitura, fica com as sondas — ou sem acúmulo ainda) e,
 * sem ela, as sondas de tela do quadro anterior em volta do ponto (`taps`, pela confiança `screen`) e os pesos `w` das
 * sondas do mundo no que elas não cobrem — calculados uma vez para todas as gerações.
 */
struct GiBounce {
    cell: u32,
    taps: GiScreenTaps,
    screen: f32,
    w: GiGenerationWeights,
}

fn gi_bounce_at(f: GiShadeFactors, p: vec3f, n: vec3f, v: vec3f, reach: f32, insert: bool) -> GiBounce {
    var b: GiBounce;
    b.cell = NONE;
    if (!f.translucent) {
        let cell = gi_cache_touch(p, n, insert);
        if (gi_cache_ready(cell)) {
            b.cell = cell;
            return b;
        }
    }
    b.taps = gi_screen_history_taps(p, n);
    b.screen = select(gi_screen_history_confidence(b.taps), 0.0, f.translucent);
    if (b.screen < 1.0) { b.w = gi_generation_weights(p, n, v, reach); }
    return b;
}

/**
 * A luz rebatida que sai do ponto atingido pela irradiância da geração `k`, pelos fatores `f` do fechamento: a do cache
 * na célula do ponto ou, sem ela, a das sondas de tela pela confiança delas e a das sondas do mundo no que falta.
 */
fn gi_screen_bounce(f: GiShadeFactors, p: vec3f, n: vec3f, v: vec3f, reach: f32, k: u32, b: GiBounce) -> vec3f {
    if (b.cell != NONE) { return (f.front + f.back) * gi_cache_irradiance(b.cell, k) / PI; }
    var out = vec3f(0.0);
    if (b.screen > 0.0) {
        let e = gi_screen_history_gather(b.taps, GI_SCREEN_HISTORY_GENERATIONS + k).rgb / PI;
        out = b.screen * (f.front + f.back) * e;
    }
    if (b.screen < 1.0) { out += (1.0 - b.screen) * gi_shade_indirect_weighted(f, p, n, v, reach, b.w, k); }
    return out;
}

/** A radiância de cada geração que volta por um raio, por invocação (a soma por sonda é do grupo). */
var<workgroup> gi_screen_partial: array<vec4f, WORKGROUP_SIZE * GI_SCREEN_MAX_BOUNCES>;

/** A sonda de tela de um raio: o índice, o raio dela, a posição e a normal, e se ela lança no quadro. */
struct GiScreenRay {
    i: u32,
    k: u32,
    valid: bool,
    update: bool,
    probe: vec4f,
    n0: vec3f,
}

fn gi_screen_ray(j: u32) -> GiScreenRay {
    let rays = gi.screen.z;
    let i = j / rays;
    let valid = i < gi_screen_total();
    let at = gi_screen_probe_at(min(i, gi_screen_total() - 1u));
    let probe = gi_screen_work[at];
    let n0 = gi_screen_work[at + 1u];
    // A decisão da colocação (`gi_screen_place`): na vez no rodízio ou sem histórico.
    let update = valid && probe.w > 0.0 && n0.w > 0.75;
    return GiScreenRay(i, j % rays, valid, update, probe, n0.xyz);
}

/** A origem dos raios da sonda em `probe` (xyz; w: a distância da câmera) de normal `n0`. */
fn gi_screen_origin(probe: vec4f, n0: vec3f) -> vec3f {
    // Afasta a origem da superfície em proporção à distância (a precisão do acerto da câmera cai com ela).
    return probe.xyz + n0 * (1e-3 + probe.w * 1e-4);
}

/**
 * O acerto `hit` do raio de direção `dir` que sai de `origin` (a sonda de normal `n0`) no índice `w` da onda: o trecho
 * para os meios, a transmitância dos volumes e a distância na carga (a distância máxima no escape; negativa na face de
 * trás) e, na face da frente, o acerto. `kept`: o acerto guardado posto de volta, que não junta de novo na origem a luz
 * das superfícies emissoras.
 */
fn gi_screen_hit_put(w: u32, n0: vec3f, origin: vec3f, dir: vec3f, hit: RayHit, kept: bool) {
    let max_dist = gi.tuning.w;
    // Os volumes atravessados (a água) atenuam o que o raio traz: a transmitância do trecho é de `gi_wave_through_main`
    // (o trecho gravado aqui), que multiplica a carga.
    let through = vec3f(1.0);
    // A amostra do espalhamento no trecho (a face de trás fica fora da média).
    gi_wave_scatter_put(w, origin, dir, select(min(hit.t, max_dist), 0.0, hit.face < 0.0 && hit.t < max_dist));
    // O raio que entra na média junta na origem a luz das superfícies emissoras (spec 042, R9).
    if (gi.counts.y > 0u && (hit.t >= max_dist || hit.face >= 0.0)) {
        let emitter = select(NONE, hit.instance, hit.t < max_dist && ray_scene_emitter(hit.instance));
        if (kept) { gi_wave_scatter_kept(w, n0, emitter); } else { gi_wave_scatter_gather(w, n0, emitter); }
    }
    if (hit.t >= max_dist || hit.face < 0.0) {
        ray_wave_put_empty(w, vec4f(through, select(-1.0, max_dist, hit.t >= max_dist)));
        return;
    }
    let s = ray_hit_surface(hit, gi.extra.w, 0.0);
    ray_wave_put_glowing(w, s.index, s.slot, s.sample.frame_position, s.sample.normal, s.sample.uv, gi.extra.w, 0.0,
        0.0, s.material, s.emission, vec4f(through, hit.t),
        array<vec4f, 2>(s.sample.attributes0, s.sample.attributes1));
    // A direção do raio para a luz direta no acerto (`gi_wave_direct_main`).
    ray_wave_tag(w, pack2x16snorm(oct_encode(dir)));
}

/**
 * O acerto de cada raio das sondas de tela que lançam (spec 039: o material fora do traçado): a transmitância dos
 * volumes e a distância na carga da onda (a distância máxima no escape; negativa na face de trás ou sem lançar) e, na
 * face da frente, o acerto na onda. Guarda onde os primeiros raios bateram (`gi_screen_kept`).
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_screen_hit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (j >= gi_screen_total() * gi.screen.z) { return; }
    let r = gi_screen_ray(j);
    // O índice na onda: depois dos raios das sondas do mundo.
    let w = gi_wave_screen_first() + j;
    if (!r.update) {
        ray_wave_put_empty(w, vec4f(0.0, 0.0, 0.0, -1.0));
        gi_wave_scatter_put(w, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 0.0);
        return;
    }
    let origin = gi_screen_origin(r.probe, r.n0);
    let max_dist = gi.tuning.w;
    let ray = gi_screen_ray_record(r.i, r.k);
    // Peso negativo (o raio que a sonda extra não lança): fora da média, sem traçar.
    if (ray.w < 0.0) {
        ray_wave_put_empty(w, vec4f(0.0, 0.0, 0.0, -1.0));
        gi_wave_scatter_put(w, origin, ray.xyz, 0.0);
        gi_kept_put_hit(r.i, r.k, NONE, NONE, vec2f(0.0), -1.0);
        return;
    }
    // Peso 0 (a direção do guia abaixo do horizonte): conta na média sem luz, sem traçar.
    if (ray.w <= 0.0) {
        ray_wave_put_empty(w, vec4f(0.0, 0.0, 0.0, max_dist));
        gi_wave_scatter_put(w, origin, ray.xyz, 0.0);
        if (gi.counts.y > 0u) { gi_wave_scatter_gather(w, r.n0, NONE); }
        gi_kept_put_hit(r.i, r.k, NONE, NONE, vec2f(0.0), max_dist);
        return;
    }
    let dir = ray.xyz;
    let hit = ray_scene_gather(origin, dir, max_dist);
    gi_kept_put_hit(r.i, r.k, hit.instance, hit.primitive, hit.bary,
        select(hit.t, -1.0, hit.face < 0.0 && hit.t < max_dist));
    gi_screen_hit_put(w, r.n0, origin, dir, hit, false);
}

/**
 * Os acertos guardados de volta na onda (spec 042), uma invocação por raio guardado, com uma luz ou a cena mudando: os
 * da sonda que lança no quadro e os guardou na última vez dela no rodízio, do mesmo lugar — o acerto refeito de onde o
 * raio bateu, sem traçar, ou, com a cena mudando (`gi_kept_retrace`), o raio lançado de novo (um objeto pode ter
 * entrado ou saído do caminho dele; a sombra dele nos pontos atingidos é dos raios de sombra da luz direta); o
 * material, a luz direta e os rebatimentos seguem pela onda como os dos raios novos. Fora disso, o índice vazio (fora
 * da média). Antes dos acertos novos, que gravam por cima.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_screen_kept_hit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let kept = gi.screen.w;
    if (gi.counts.z == 0u || j >= gi_screen_total() * kept) { return; }
    let i = j / kept;
    let w = gi_wave_kept_first() + j;
    let r = gi_screen_ray(i * gi.screen.z);
    let at = gi_kept_ray_at(i, j % kept);
    let t = bitcast<f32>(gi_screen_kept[at + 4u]);
    if (!r.update || t < 0.0 || !gi_kept_valid(i, gi_screen_origin(r.probe, r.n0), r.probe.w)) {
        ray_wave_put_empty(w, vec4f(0.0, 0.0, 0.0, -1.0));
        gi_wave_scatter_put(w, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 0.0);
        return;
    }
    let origin = gi_kept_origin(i);
    let ray = gi_kept_ray(at);
    let point = gi_kept_gather_point(at);
    // Peso 0: conta na média sem luz, como no quadro em que foi lançado (a origem juntou os pontos de luz).
    if (ray.w <= 0.0) {
        ray_wave_put_empty(w, vec4f(0.0, 0.0, 0.0, gi.tuning.w));
        gi_wave_scatter_put(w, origin, ray.xyz, 0.0);
        if (gi.counts.y > 0u) {
            gi_wave_scatter_kept(w, r.n0, NONE);
            gi_wave_scatter_then(w, u32(point.x), point.y);
        }
        return;
    }
    var hit = ray_miss();
    if (gi_kept_retrace()) {
        hit = ray_scene_gather(origin, ray.xyz, gi.tuning.w);
    } else {
        hit.instance = gi_screen_kept[at];
        hit.primitive = gi_screen_kept[at + 1u];
        hit.bary = vec2f(bitcast<f32>(gi_screen_kept[at + 2u]), bitcast<f32>(gi_screen_kept[at + 3u]));
        hit.t = t;
        hit = ray_scene_resolve(hit, origin, ray.xyz);
    }
    gi_screen_hit_put(w, r.n0, origin, ray.xyz, hit, true);
    gi_wave_scatter_then(w, u32(point.x), point.y);
}

/** A luz que volta por um raio em cada geração (antes da das superfícies emissoras na origem) e se ele entra na média. */
struct GiScreenLight {
    sums: array<vec3f, GI_SCREEN_MAX_BOUNCES>,
    counted: f32,
}

/**
 * A luz de cada geração que volta pelo raio de direção `dir` e peso `weight` (cos / pdf) no índice `wi` da onda, pelo
 * acerto e pelo fechamento avaliado nela: no escape, o ambiente; no acerto, a luz direta e a emissão (g = 0) mais a luz
 * rebatida pela irradiância da geração g − 1 no ponto. A face de trás fica fora (`counted` 0).
 */
fn gi_screen_ray_light(wi: u32, dir: vec3f, weight: f32, bounces: u32) -> GiScreenLight {
    var out: GiScreenLight;
    let max_dist = gi.tuning.w;
    let traced = ray_wave_entries[wi].hit.payload;
    // A luz das fontes espalhada no trecho e o albedo do meio (T058).
    let scatter = gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi + 3u];
    // A transmitância dos volumes multiplica toda a luz do raio.
    let through = traced.rgb;
    if (traced.w >= 0.0) { out.counted = 1.0; }
    if (traced.w >= max_dist) {
        let env = gi_through(scene_environment(dir), through, scatter) * weight;
        for (var g = 0u; g < bounces; g++) { out.sums[g] = env; }
    } else if (traced.w >= 0.0) {
        let v = -dir;
        let h = ray_wave_entries[wi].hit;
        // A luz direta e a emissão no acerto e os fatores do fechamento, da passada da onda (`gi_wave_direct_main`).
        let lit = gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi];
        let direct = lit.rgb;
        let f = GiShadeFactors(gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi + 1u].rgb, gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi + 2u].rgb, lit.w > 0.0);
        out.sums[0] = gi_through(direct, through, scatter) * weight;
        if (bounces > 1u) {
            let b = gi_bounce_at(f, h.position, h.normal, v, traced.w, true);
            for (var g = 1u; g < bounces; g++) {
                out.sums[g] = gi_through(direct + gi_screen_bounce(f, h.position, h.normal, v, traced.w, g - 1u, b), through,
                    scatter) * weight;
            }
        }
    }
    return out;
}

/**
 * Uma invocação por raio (o grupo cobre WORKGROUP_SIZE / raios sondas inteiras — os raios por sonda dividem o grupo),
 * pelo acerto e pelo fechamento avaliado na onda; a primeira invocação de cada sonda soma os raios dela na memória do
 * grupo e grava E_g = média de L · peso.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_screen_trace_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let rays = gi.screen.z;
    let r = gi_screen_ray(j);
    let i = r.i;
    let k = r.k;
    let bounces = min(gi.bounces.x, GI_SCREEN_MAX_BOUNCES);
    var sums: array<vec3f, GI_SCREEN_MAX_BOUNCES>;
    // 1 quando o raio entra na média (escape ou face da frente); a face de trás fica fora do numerador e do denominador.
    var counted = 0.0;
    let valid_probe = r.valid;
    let probe = r.probe;
    let update = r.update;
    if (update) {
        let ray = gi_screen_ray_record(i, k);
        // O índice na onda: depois dos raios das sondas do mundo.
        let wi = gi_wave_screen_first() + j;
        // O peso da amostragem (cos / pdf) multiplica toda a luz do raio.
        let light = gi_screen_ray_light(wi, ray.xyz, max(ray.w, 0.0), bounces);
        sums = light.sums;
        counted = light.counted;
        // O que fica guardado dos primeiros raios (`gi_screen_kept`; onde bateram, o acerto gravou): a direção, o peso
        // e a luz de cada geração; no primeiro, o cabeçalho da sonda.
        if (k < gi.screen.w) {
            let at = gi_kept_ray_at(i, k);
            gi_kept_put_ray(at, ray.xyz, max(ray.w, 0.0));
            for (var g = 0u; g < bounces; g++) { gi_kept_put_light(at, g, sums[g]); }
            var point = vec2f(0.0);
            var gathered = vec3f(0.0);
            if (counted > 0.0 && gi.counts.y > 0u) {
                point = gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi + 5u].xy;
                gathered = gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi + 4u].rgb;
            }
            gi_kept_put_gather(at, point, gathered);
            if (k == 0u) { gi_kept_put_probe(i, gi_screen_origin(probe, r.n0)); }
        }
        // A irradiância das superfícies emissoras na sonda (um ponto de luz por raio que entra na média): em todas as
        // gerações, como a emissão que o raio trazia do acerto (spec 042, R9).
        if (counted > 0.0 && gi.counts.y > 0u) {
            let own = gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi + 4u].rgb;
            for (var g = 0u; g < bounces; g++) { sums[g] += own; }
        }
    }
    for (var g = 0u; g < bounces; g++) {
        gi_screen_partial[lid * GI_SCREEN_MAX_BOUNCES + g] = vec4f(sums[g], counted);
    }
    workgroupBarrier();
    if (!valid_probe || k != 0u) { return; }
    if (!update && probe.w > 0.0) {
        // Sem raios no quadro: o acúmulo herda o histórico (marca na primeira geração).
        gi_screen_work[gi_screen_fresh_at(i, 0u)] = vec4f(0.0, 0.0, 0.0, -1.0);
        return;
    }
    for (var g = 0u; g < bounces; g++) {
        var total = vec4f(0.0);
        for (var q = 0u; q < rays; q++) { total += gi_screen_partial[(lid + q) * GI_SCREEN_MAX_BOUNCES + g]; }
        // Todos pela face de trás (a sonda dentro da geometria): sem luz.
        gi_screen_work[gi_screen_fresh_at(i, g)] = vec4f(total.rgb / max(total.w, 1.0), 0.0);
    }
}

/**
 * A mudança da irradiância de cada sonda pelos acertos guardados (spec 042), uma invocação por raio guardado (os de uma
 * sonda no mesmo grupo: `gi.screen.w` divide o grupo), com uma luz mudando e a cena parada: a luz de agora em cada
 * ponto (`gi_screen_kept_hit_main` o pôs na onda) menos a guardada do quadro em que o raio foi lançado, em cada
 * geração. A primeira invocação de cada sonda grava a média (`gi_screen_shift_at`; w: 1 com algum raio guardado na
 * média). Antes de `gi_screen_trace_main`, que grava a luz do quadro por cima da guardada.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_screen_relight_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let kept = max(gi.screen.w, 1u);
    let i = j / kept;
    let q = j % kept;
    let live = gi.counts.z != 0u && i < gi_screen_total();
    let bounces = min(gi.bounces.x, GI_SCREEN_MAX_BOUNCES);
    var change: array<vec3f, GI_SCREEN_MAX_BOUNCES>;
    var counted = 0.0;
    if (live) {
        let wi = gi_wave_kept_first() + j;
        if (ray_wave_entries[wi].hit.payload.w >= 0.0) {
            let at = gi_kept_ray_at(i, q);
            let ray = gi_kept_ray(at);
            let light = gi_screen_ray_light(wi, ray.xyz, ray.w, bounces);
            counted = light.counted;
            // A mudança da luz dos pontos de luz na origem (o ponto de luz refletida escolhido então, com a luz de
            // agora), em todas as gerações.
            var gathered = vec3f(0.0);
            if (gi_kept_gather_point(at).x > 0.0) {
                gathered = gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi + 4u].rgb - gi_kept_gather(at);
            }
            for (var g = 0u; g < bounces; g++) { change[g] = light.sums[g] - gi_kept_light(at, g) + gathered; }
        }
    }
    for (var g = 0u; g < bounces; g++) {
        gi_screen_partial[lid * GI_SCREEN_MAX_BOUNCES + g] = vec4f(change[g], counted);
    }
    workgroupBarrier();
    if (!live || q != 0u) { return; }
    for (var g = 0u; g < bounces; g++) {
        var total = vec4f(0.0);
        for (var o = 0u; o < kept; o++) { total += gi_screen_partial[(lid + o) * GI_SCREEN_MAX_BOUNCES + g]; }
        gi_screen_work[gi_screen_shift_at(i, g)] = vec4f(total.rgb / max(total.w, 1.0), min(total.w, 1.0));
    }
}
