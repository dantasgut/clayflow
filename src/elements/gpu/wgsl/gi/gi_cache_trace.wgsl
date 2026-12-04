// Raios do cache de irradiância nas superfícies (spec 034, T059): por célula da lista do quadro (`gi_cache_select_main`),
// `gi.cache.z` raios em cosseno a partir do ponto da célula, na rodada da onda entre os raios das sondas do mundo e os
// das de tela (`gi_wave_cache_first`). No acerto, como nos raios das sondas de tela: a luz direta e a emissão (g = 0)
// mais, de g ≥ 1, a irradiância da geração g − 1 no ponto atingido pelo próprio cache (`gi_bounce_at`: a célula do
// acerto; sem acúmulo ainda, as sondas de tela e as do mundo). Grava a média de L · π (o peso do cosseno) de cada
// geração por célula, que `gi_cache_blend_main` acumula.
// Os acertos guardados (spec 042, `gi_cache_kept`): o acerto e a luz de cada raio ficam guardados; com uma luz mudando
// e a cena parada, `gi_cache_kept_hit_main` põe os da última vez da célula de volta na onda (sem traçar) e
// `gi_cache_relight_main` grava, por célula, a luz de agora neles menos a guardada — a mudança da irradiância de cada
// geração. Aqui os guardados e os do quadro ficam na saída do quadro, por posição da lista (`gi_cache_held_at`): os
// kernels de `gi_cache_kept` os trazem da série e os levam para ela.
// Requer: gi_screen_trace (e o que ela requer), basis, sampling, gi_surface_cache, gi_cache_list_read,
// gi_cache_fresh.

/** O raio `j` do cache no quadro: a posição na lista, o raio da célula e a célula (NONE fora da lista). */
struct GiCacheRay {
    slot: u32,
    k: u32,
    cell: u32,
}

fn gi_cache_ray(j: u32) -> GiCacheRay {
    let slot = j / gi.cache.z;
    var cell = NONE;
    if (slot < gi_cache_listed()) { cell = gi_cache_list_read[1u + slot]; }
    return GiCacheRay(slot, j % gi.cache.z, cell);
}

/** O ponto e a normal da célula. */
fn gi_cache_point(cell: u32) -> vec3f {
    let at = gi_cache_at(cell, 4u);
    return bitcast<vec3f>(vec3u(atomicLoad(&gi_cache[at]), atomicLoad(&gi_cache[at + 1u]), atomicLoad(&gi_cache[at + 2u])));
}

fn gi_cache_normal(cell: u32) -> vec3f {
    return oct_decode(unpack2x16snorm(atomicLoad(&gi_cache[gi_cache_at(cell, 3u)])));
}

/**
 * Direção do raio `k` da célula no quadro `frame` da série: cosseno pela sequência R2 deslocada por célula e quadro (os
 * `gi.cache.z` raios cobrem o hemisfério por igual; o deslocamento muda a cada quadro). Peso cos / pdf = π.
 */
fn gi_cache_dir(cell: u32, k: u32, n: vec3f, frame: u32) -> vec3f {
    let h = random_seed(RANDOM_STREAM_GI_CACHE, cell, frame);
    let shift = vec2f(f32(h & 0xFFFFu), f32(h >> 16u)) / 65536.0;
    let u = fract(vec2f(0.7548776662, 0.5698402910) * f32(k + 1u) + shift);
    return normalize(basis_duff(n) * sample_cosine(u));
}

/**
 * A origem do raio `k` da célula no quadro `frame` da série: um ponto sorteado no quadrado da célula no plano do ponto dela (o centro da
 * célula projetado no plano, ± meio lado nos dois eixos da superfície) — a célula guarda a média da irradiância na área
 * dela, não a de um ponto: o ponto que a criou, perto da base de um objeto ou de uma quina, deixava a célula inteira
 * mais clara ou mais escura que a média que os acertos nela leem.
 */
fn gi_cache_origin(cell: u32, k: u32, n: vec3f, frame: u32) -> vec3f {
    let p = gi_cache_point(cell);
    let size = bitcast<f32>(atomicLoad(&gi_cache[gi_cache_at(cell, 7u)]));
    let center = (floor(p / size) + 0.5) * size;
    let q = center - n * dot(center - p, n);
    let h = random_seed(RANDOM_STREAM_GI_CACHE, cell ^ 0x68bc21ebu, frame * 64u + k);
    let t = vec2f(f32(h & 0xFFFFu), f32(h >> 16u)) / 65536.0 - 0.5;
    let b = basis_duff(n);
    let at = q + (b[0] * t.x + b[1] * t.y) * size;
    // Afasta a origem da superfície em proporção à distância da origem do mundo (a precisão do acerto).
    return at + n * (1e-3 + length(at) * 1e-4);
}

/**
 * A semente do sorteio da luz no acerto do raio `k` da célula lançado no quadro `frame` da série: do raio, não do índice
 * dele na onda (a posição da célula na lista muda a cada quadro) — o acerto guardado é recalculado com a mesma.
 */
fn gi_cache_seed(cell: u32, k: u32, frame: u32) -> u32 {
    return random_seed(RANDOM_STREAM_GI_CACHE, (cell * 64u + k) ^ 0x3c6ef372u, frame);
}

/**
 * Grava na saída do quadro onde o raio `k` da célula na posição `slot` bateu: `t` negativo fora da média (a face de
 * trás), o do escape sem acerto.
 */
fn gi_cache_held_put_hit(slot: u32, k: u32, instance: u32, primitive: u32, bary: vec2f, t: f32) {
    let at = gi_cache_held_at(slot, k);
    gi_cache_fresh[at] = bitcast<vec4f>(vec4u(instance, primitive, bitcast<u32>(bary.x), bitcast<u32>(bary.y)));
    gi_cache_fresh[at + 1u] = vec4f(t, 0.0, 0.0, 0.0);
}

/**
 * O acerto de cada raio do cache na onda (o material fora do traçado, spec 039). Grava onde cada raio bateu na saída
 * do quadro, para ficar guardado (`gi_cache_kept`).
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_cache_hit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (j >= gi.cache.y * gi.cache.z) { return; }
    let w = gi_wave_cache_first() + j;
    let r = gi_cache_ray(j);
    if (r.cell == NONE) {
        ray_wave_put_empty(w, vec4f(0.0, 0.0, 0.0, -1.0));
        gi_wave_scatter_put(w, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 0.0);
        return;
    }
    let n = gi_cache_normal(r.cell);
    let origin = gi_cache_origin(r.cell, r.k, n, gi.rays.y);
    let max_dist = gi.tuning.w;
    let dir = gi_cache_dir(r.cell, r.k, n, gi.rays.y);
    let hit = ray_scene_hit(origin, dir, max_dist);
    gi_cache_held_put_hit(r.slot, r.k, hit.instance, hit.primitive, hit.bary,
        select(hit.t, -1.0, hit.face < 0.0 && hit.t < max_dist));
    gi_screen_hit_put(w, n, origin, dir, hit, false);
    gi_wave_scatter_seed(w, gi_cache_seed(r.cell, r.k, gi.rays.y));
}

/**
 * Os acertos guardados de volta na onda (spec 042), uma invocação por raio da vaga do cache, com uma luz mudando e a
 * cena parada: os da célula da lista do quadro que os guardou há pouco para a chave que a ocupa — o acerto refeito de
 * onde o raio bateu, sem traçar, com a origem, a direção e a semente do quadro em que foi lançado; o material, a luz
 * direta e os rebatimentos seguem pela onda como os dos raios novos. Fora disso, o índice vazio (fora da média). Antes
 * dos acertos novos, que gravam por cima.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_cache_kept_hit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (gi.counts.z == 0u || j >= gi.cache.y * gi.cache.z) { return; }
    let w = gi_wave_cache_kept_first() + j;
    let r = gi_cache_ray(j);
    var live = r.cell != NONE;
    var t = -1.0;
    let at = gi_cache_held_at(r.slot, r.k);
    let then = gi_cache_fresh[gi_cache_then_at(r.slot)];
    if (live) {
        t = gi_cache_fresh[at + 1u].x;
        live = then.y > 0.0 && t >= 0.0;
    }
    if (!live) {
        ray_wave_put_empty(w, vec4f(0.0, 0.0, 0.0, -1.0));
        gi_wave_scatter_put(w, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 0.0);
        return;
    }
    let launched = bitcast<u32>(then.x);
    let n = gi_cache_normal(r.cell);
    let origin = gi_cache_origin(r.cell, r.k, n, launched);
    let dir = gi_cache_dir(r.cell, r.k, n, launched);
    let held = bitcast<vec4u>(gi_cache_fresh[at]);
    var hit = ray_miss();
    hit.instance = held.x;
    hit.primitive = held.y;
    hit.bary = bitcast<vec2f>(held.zw);
    hit.t = t;
    gi_screen_hit_put(w, n, origin, dir, ray_scene_resolve(hit, origin, dir), true);
    gi_wave_scatter_seed(w, gi_cache_seed(r.cell, r.k, launched));
}

/** A irradiância de cada geração que volta por um raio, por invocação (a soma por célula é do grupo). */
var<workgroup> gi_cache_partial: array<vec4f, WORKGROUP_SIZE * GI_SCREEN_MAX_BOUNCES>;

/**
 * Uma invocação por raio (os raios de uma célula no mesmo grupo: `gi.cache.z` divide o grupo); a primeira de cada célula
 * soma os raios dela e grava a média de L · π de cada geração (w: a fração dos raios na média — a face de trás fica
 * fora). Grava a luz de cada raio na saída do quadro, para ficar guardada (`gi_cache_kept`; onde bateu, o acerto
 * gravou).
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_cache_trace_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let rays = gi.cache.z;
    let r = gi_cache_ray(j);
    let bounces = min(gi.bounces.x, GI_SCREEN_MAX_BOUNCES);
    var sums: array<vec3f, GI_SCREEN_MAX_BOUNCES>;
    var counted = 0.0;
    if (j < gi.cache.y * rays && r.cell != NONE) {
        let wi = gi_wave_cache_first() + j;
        let dir = gi_cache_dir(r.cell, r.k, gi_cache_normal(r.cell), gi.rays.y);
        let light = gi_screen_ray_light(wi, dir, PI, bounces, false);
        sums = light.sums;
        counted = light.counted;
        // O que fica guardado do raio: a luz de cada geração.
        let at = gi_cache_held_at(r.slot, r.k);
        for (var g = 0u; g < bounces; g++) { gi_cache_fresh[at + 2u + g] = vec4f(sums[g], 0.0); }
        // A irradiância das superfícies emissoras na célula (um ponto de luz por raio que entra na média; spec 042, R9).
        if (counted > 0.0 && gi.counts.y > 0u) {
            let own = gi_wave_light_read[GI_WAVE_LIGHT_WORDS * wi + 4u].rgb;
            for (var g = 0u; g < bounces; g++) { sums[g] += own; }
        }
    }
    for (var g = 0u; g < bounces; g++) {
        gi_cache_partial[lid * GI_SCREEN_MAX_BOUNCES + g] = vec4f(sums[g], counted);
    }
    workgroupBarrier();
    if (r.cell == NONE || r.k != 0u || j >= gi.cache.y * rays) { return; }
    for (var g = 0u; g < bounces; g++) {
        var total = vec4f(0.0);
        for (var q = 0u; q < rays; q++) { total += gi_cache_partial[(lid + q) * GI_SCREEN_MAX_BOUNCES + g]; }
        gi_cache_fresh[gi_cache_fresh_at(r.slot, g)] = vec4f(total.rgb / max(total.w, 1.0), total.w / f32(rays));
    }
}

/**
 * A mudança da irradiância de cada célula pelos acertos guardados (spec 042), uma invocação por raio da vaga do cache
 * (os de uma célula no mesmo grupo), com uma luz mudando e a cena parada: a luz de agora em cada ponto
 * (`gi_cache_kept_hit_main` o pôs na onda) menos a guardada do quadro em que o raio foi lançado, em cada geração. A
 * primeira invocação de cada célula grava a média (`gi_cache_shift_at`; w: 1 com algum raio guardado na média). Antes
 * de `gi_cache_trace_main`, que grava a luz do quadro por cima da guardada.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_cache_relight_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let rays = gi.cache.z;
    let r = gi_cache_ray(j);
    let bounces = min(gi.bounces.x, GI_SCREEN_MAX_BOUNCES);
    let live = j < gi.cache.y * rays && r.cell != NONE;
    var change: array<vec3f, GI_SCREEN_MAX_BOUNCES>;
    var counted = 0.0;
    if (live && gi.counts.z != 0u) {
        let wi = gi_wave_cache_kept_first() + j;
        if (ray_wave_entries[wi].hit.payload.w >= 0.0) {
            let launched = bitcast<u32>(gi_cache_fresh[gi_cache_then_at(r.slot)].x);
            let dir = gi_cache_dir(r.cell, r.k, gi_cache_normal(r.cell), launched);
            let light = gi_screen_ray_light(wi, dir, PI, bounces, false);
            let at = gi_cache_held_at(r.slot, r.k);
            counted = light.counted;
            for (var g = 0u; g < bounces; g++) { change[g] = light.sums[g] - gi_cache_fresh[at + 2u + g].rgb; }
        }
    }
    for (var g = 0u; g < bounces; g++) {
        gi_cache_partial[lid * GI_SCREEN_MAX_BOUNCES + g] = vec4f(change[g], counted);
    }
    workgroupBarrier();
    if (!live || r.k != 0u) { return; }
    for (var g = 0u; g < bounces; g++) {
        var total = vec4f(0.0);
        for (var q = 0u; q < rays; q++) { total += gi_cache_partial[(lid + q) * GI_SCREEN_MAX_BOUNCES + g]; }
        gi_cache_fresh[gi_cache_shift_at(r.slot, g)] = vec4f(total.rgb / max(total.w, 1.0), min(total.w, 1.0));
    }
}
