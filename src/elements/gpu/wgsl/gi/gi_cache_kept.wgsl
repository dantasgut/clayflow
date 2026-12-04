// Os acertos guardados das células do cache de irradiância nas superfícies (spec 042): a mesma medida das sondas de
// tela (`gi_screen_kept`), nas células. Cada célula guarda, dos raios da última vez em que foi atualizada, onde o raio
// bateu (a instância, a primitiva, as baricêntricas e a distância — nada que dependa da luz) e a luz que ele trouxe em
// cada rebatimento. Com uma luz mudando e a cena parada (`gi.counts.z`), a célula que é atualizada de novo recalcula a
// luz nesses pontos com as luzes de agora e o sorteio de então (`gi_cache_kept_hit_main`, `gi_cache_relight_main`): a
// diferença para a luz guardada é a mudança da irradiância da célula, que o acúmulo soma ao que ela tinha em vez de
// encurtar a memória (`gi_cache_blend_main`). Em todos os rebatimentos: a luz rebatida que o raio lê no ponto atingido
// vem de outra célula, que anda pela mesma medida — a diferença dela entre dois quadros é a mudança, não o ruído de uma
// memória curta.
// A direção e a origem de cada raio saem do sorteio da célula no quadro em que ele foi lançado (o carimbo), sem guardar.
// Estado entre quadros numa série por páginas do trabalho do `ProbeFlow` (spec 037), uma página por célula: o carimbo
// (o quadro da série em que a célula lançou, + 1; 0 sem nada), a chave e a época da série das sondas; depois os raios.
// Em palavras inteiras (os f32 pelos bits).
// Os kernels dos raios das células não ligam a série: trabalham na saída do quadro (`gi_cache_fresh`), por posição da
// lista — `gi_cache_kept_load_main` copia para lá o que cada célula da lista guardou (antes dos raios, com uma luz
// mudando) e `gi_cache_kept_save_main` guarda de lá os raios do quadro (depois deles). Com a série ligada, o kernel da
// luz dos raios passava do que o adaptador concede por estágio nas cenas com mais contribuintes da luz.
// Requer: WORKGROUP_SIZE, NONE, gi, gi_probe_clock, gi_surface_cache, gi_cache_kept, gi_cache_fresh.

/** Palavras do cabeçalho de uma célula: o carimbo, a chave, a época e uma livre. */
const GI_CACHE_KEPT_HEAD: u32 = 4u;
/**
 * Palavras de um raio antes da luz: a instância, a primitiva, as baricêntricas (2) e a distância (negativa: fora da
 * média; a do escape: sem acerto). Depois, a luz de cada rebatimento (3 por rebatimento).
 */
const GI_CACHE_KEPT_HIT: u32 = 5u;
/**
 * Quadros no máximo entre o lançamento e a medida: a cena parada vale pelos `GI_CHANGE_FRAMES` quadros anteriores
 * (`gi.counts.z` só passa de 0 depois deles), e a célula fora do rodízio por mais tempo recomeça a medida.
 */
const GI_CACHE_KEPT_AGE: u32 = 8u;

/** Palavras de um raio: o acerto e a luz de cada rebatimento. */
fn gi_cache_kept_ray_words() -> u32 {
    return GI_CACHE_KEPT_HIT + 3u * gi.bounces.x;
}

/** Índice do cabeçalho da célula. */
fn gi_cache_kept_at(cell: u32) -> u32 {
    return cell * (GI_CACHE_KEPT_HEAD + gi.cache.z * gi_cache_kept_ray_words());
}

/** Índice do raio guardado `k` da célula. */
fn gi_cache_kept_ray_at(cell: u32, k: u32) -> u32 {
    return gi_cache_kept_at(cell) + GI_CACHE_KEPT_HEAD + k * gi_cache_kept_ray_words();
}

/**
 * Os raios guardados da célula valem para a chave `key` que a ocupa agora? Guardados há até `GI_CACHE_KEPT_AGE`
 * quadros, para a mesma chave e nesta época da série.
 */
fn gi_cache_kept_valid(cell: u32, key: u32) -> bool {
    let at = gi_cache_kept_at(cell);
    let stamp = gi_cache_kept[at];
    if (stamp == 0u || gi_cache_kept[at + 1u] != key || gi_cache_kept[at + 2u] != gi_probe_clock.x) { return false; }
    let age = gi.rays.y + 1u - stamp;
    return age >= 1u && age <= GI_CACHE_KEPT_AGE;
}

/** A célula do raio `j` da vaga do cache (NONE fora da lista do quadro): x a posição na lista, y o raio, z a célula. */
fn gi_cache_kept_ray(j: u32) -> vec3u {
    let slot = j / gi.cache.z;
    var cell = NONE;
    if (slot < gi_cache_listed()) { cell = gi_cache_list_read[1u + slot]; }
    return vec3u(slot, j % gi.cache.z, cell);
}

/**
 * O que cada célula da lista do quadro guardou, na saída do quadro (`gi_cache_held_at`), uma invocação por raio da vaga
 * do cache, com uma luz mudando e a cena parada: o acerto e a luz de cada rebatimento do raio e, pelo primeiro, o
 * cabeçalho (`gi_cache_then_at`: o quadro do lançamento e se os guardados valem). Depois da lista, antes dos raios.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_cache_kept_load_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (gi.counts.z == 0u || j >= gi.cache.y * gi.cache.z) { return; }
    let r = gi_cache_kept_ray(j);
    var valid = false;
    if (r.z != NONE) { valid = gi_cache_kept_valid(r.z, atomicLoad(&gi_cache[gi_cache_at(r.z, 0u)])); }
    if (r.y == 0u) {
        var launched = 0u;
        if (valid) { launched = gi_cache_kept[gi_cache_kept_at(r.z)] - 1u; }
        gi_cache_fresh[gi_cache_then_at(r.x)] = vec4f(bitcast<f32>(launched), select(0.0, 1.0, valid), 0.0, 0.0);
    }
    if (!valid) { return; }
    let src_at = gi_cache_kept_ray_at(r.z, r.y);
    let dst_at = gi_cache_held_at(r.x, r.y);
    gi_cache_fresh[dst_at] = bitcast<vec4f>(vec4u(gi_cache_kept[src_at], gi_cache_kept[src_at + 1u], gi_cache_kept[src_at + 2u],
        gi_cache_kept[src_at + 3u]));
    gi_cache_fresh[dst_at + 1u] = vec4f(bitcast<f32>(gi_cache_kept[src_at + 4u]), 0.0, 0.0, 0.0);
    for (var g = 0u; g < gi.bounces.x; g++) {
        let l = src_at + GI_CACHE_KEPT_HIT + 3u * g;
        gi_cache_fresh[dst_at + 2u + g] = vec4f(bitcast<f32>(gi_cache_kept[l]), bitcast<f32>(gi_cache_kept[l + 1u]),
            bitcast<f32>(gi_cache_kept[l + 2u]), 0.0);
    }
}

/**
 * Os raios do quadro de cada célula da lista, da saída do quadro para a série, uma invocação por raio da vaga do cache:
 * onde o raio bateu (`gi_cache_hit_main` o gravou), a luz de cada rebatimento (`gi_cache_trace_main`) e, pelo primeiro,
 * o cabeçalho da célula. Depois da luz dos raios.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_cache_kept_save_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (j >= gi.cache.y * gi.cache.z) { return; }
    let r = gi_cache_kept_ray(j);
    if (r.z == NONE) { return; }
    if (r.y == 0u) {
        let at = gi_cache_kept_at(r.z);
        gi_cache_kept[at] = gi.rays.y + 1u;
        gi_cache_kept[at + 1u] = atomicLoad(&gi_cache[gi_cache_at(r.z, 0u)]);
        gi_cache_kept[at + 2u] = gi_probe_clock.x;
    }
    let src_at = gi_cache_held_at(r.x, r.y);
    let dst_at = gi_cache_kept_ray_at(r.z, r.y);
    let hit = bitcast<vec4u>(gi_cache_fresh[src_at]);
    gi_cache_kept[dst_at] = hit.x;
    gi_cache_kept[dst_at + 1u] = hit.y;
    gi_cache_kept[dst_at + 2u] = hit.z;
    gi_cache_kept[dst_at + 3u] = hit.w;
    gi_cache_kept[dst_at + 4u] = bitcast<u32>(gi_cache_fresh[src_at + 1u].x);
    for (var g = 0u; g < gi.bounces.x; g++) {
        let light = gi_cache_fresh[src_at + 2u + g].rgb;
        let l = dst_at + GI_CACHE_KEPT_HIT + 3u * g;
        gi_cache_kept[l] = bitcast<u32>(light.x);
        gi_cache_kept[l + 1u] = bitcast<u32>(light.y);
        gi_cache_kept[l + 2u] = bitcast<u32>(light.z);
    }
}
