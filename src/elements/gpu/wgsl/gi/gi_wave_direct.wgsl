// A luz direta nos acertos da onda (spec 034, T078): depois do material avaliado por classe, a luz das fontes (raio de
// sombra pela estrutura de raios) mais a emissão em cada acerto da rodada e os fatores da luz rebatida do fechamento
// (`gi_shade_factors`), gravados no índice do raio — quatro vec4f: a luz direta (w: 1 com translúcido), os fatores da
// frente e do verso e a luz das fontes espalhada pelos meios no trecho do raio (w: o albedo do meio; spec 034 T058,
// a amostra gravada pelo acerto em `gi_wave_scatter`) — para quem soma os rebatimentos (`gi_probe_trace_main`, `gi_screen_trace_main`), que não lê o
// fechamento. A luz direta é o que liga as luzes, a estrutura de raios e os contribuintes da luz (as cáusticas, a
// transmissão das sombras); os rebatimentos ligam só o que é deles — cada kernel cabe no que o adaptador concede por
// estágio. Uma rodada leva os raios das sondas do mundo, os do cache de irradiância nas superfícies (T059, na sequência
// da luz das do mundo) e, por último, os das sondas de tela (`gi_wave_screen_first`), com a sequência da luz delas.
// Requer: WORKGROUP_SIZE, NONE, gi, gi_common, gi_shade, random, RayWaveEntry, ray_wave_entries_in, ray_wave_counts,
// gi_wave_light, gi_wave_scatter_read, ray_volume_scatter, ray_volume_transmittance.

/**
 * Pontos do espalhamento por raio: um, no ponto sorteado do trecho (spec 034, T060e) — a média sem viés vem dos raios da
 * sonda e do acúmulo; com 4 por raio (cada um com o raio de sombra), a névoa custava 0,13 ms a mais a 1280 × 720.
 */
const GI_SCATTER_SAMPLES: u32 = 1u;

/**
 * A sombra da luz de uma fonte no meio: pela estrutura de raios; a luz declarada sem sombra não a tem aqui também
 * (spec 042, T084).
 */
fn gi_medium_visibility(s: MediumLightSample, p: vec3f) -> f32 {
    if (all(s.radiance <= vec3f(0.0))) { return 0.0; }
    if (lights[s.light].castShadow != 0u && ray_scene_trace(p, s.l, min(s.dist, 1e6), true, NONE).instance != NONE) {
        return 0.0;
    }
    return 1.0;
}

/**
 * A luz das fontes que chega ao ponto `p` do meio e é espalhada para a origem do raio de direção `dir` (a fase `phase`
 * do meio no ponto), pela regra comum (`medium_light`): até `RAY_EXACT_LIGHTS` fontes, todas; acima, uma escolhida. A
 * de área por um ponto sorteado dela.
 */
fn gi_medium_light(p: vec3f, dir: vec3f, phase: MediumPhase, seed: u32) -> vec3f {
    let h = pcg_hash(seed);
    let turn = vec2f(f32(h & 0xFFFFu), f32(h >> 16u)) / 65536.0;
    let count = medium_light_count(gi.counts.x);
    if (count > RAY_EXACT_LIGHTS) {
        let s = medium_light_choose(p, dir, phase, gi.counts.x, turn, 1u, seed, false);
        return s.radiance * gi_medium_visibility(s, p);
    }
    var sum = vec3f(0.0);
    for (var i = 0u; i < RAY_EXACT_LIGHTS; i++) {
        if (i >= count) { break; }
        let s = medium_light_sample(i, p, dir, phase, turn, 1u, false);
        sum += s.radiance * gi_medium_visibility(s, p);
    }
    return sum;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_wave_direct_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    // Os registros da rodada (o maior índice gravado + 1): todos os índices abaixo foram gravados por quem traçou.
    let n = atomicLoad(&ray_wave_counts[0]);
    let first = gi_wave_screen_first();
    // Passo de grade: os grupos do despacho percorrem os registros (até a capacidade da onda).
    for (var j = gid.x; j < n; j += nwg.x * WORKGROUP_SIZE) {
        let h = ray_wave_entries_in[j].hit;
        let screen = j >= first;
        let seed = select(random_seed(RANDOM_STREAM_GI_WORLD, j, gi.rays.y),
            random_seed(RANDOM_STREAM_GI_SCREEN_LIGHT, j - first, gi.rays.y), screen);
        // A luz das fontes espalhada no trecho do raio pelos meios (todos os raios, também os que escapam).
        let trace = gi_wave_scatter_read[2u * j];
        let seg = gi_wave_scatter_read[2u * j + 1u].x;
        var scattered = vec4f(0.0);
        if (seg > 0.0) {
            let dir = oct_decode(unpack2x16snorm(bitcast<u32>(trace.w)));
            let shift = f32(random_seed(RANDOM_STREAM_GI_SCATTER, j, gi.rays.y) & 0xFFFFFFu) / 16777216.0;
            // O albedo do meio no trecho: a média das amostras pelo peso do espalhamento delas.
            var albedo = 0.0;
            var mass = 0.0;
            for (var k = 0u; k < GI_SCATTER_SAMPLES; k++) {
                // O ponto sorteado no trecho: o que os meios espalham nele (a névoa, o corpo da água), pesado pela
                // transmitância de todos os volumes da origem até ele e pelo comprimento do trecho.
                let t = seg * (f32(k) + shift) / f32(GI_SCATTER_SAMPLES);
                let at = trace.xyz + dir * t;
                let sc = ray_volume_scatter(at);
                if (all(sc.scatter <= vec3f(0.0))) { continue; }
                let weight = sc.scatter * ray_volume_transmittance(trace.xyz, dir, t, gi.extra.w) * seg;
                let m = weight.r + weight.g + weight.b;
                if (m <= 0.0) { continue; }
                scattered += vec4f(weight * gi_medium_light(at, dir, sc.phase, seed + k), 0.0);
                albedo += sc.albedo * m;
                mass += m;
            }
            scattered = vec4f(scattered.rgb / f32(GI_SCATTER_SAMPLES), select(0.0, albedo / mass, mass > 0.0));
        }
        gi_wave_light[4u * j + 3u] = scattered;
        // Sem acerto (escape, face de trás, sonda fora da vez): nenhuma luz no ponto.
        if (h.cls == NONE || h.payload.w < 0.0) {
            gi_wave_light[4u * j] = vec4f(0.0);
            continue;
        }
        // A direção do raio na etiqueta do registro (octaédrica de 16 bits por eixo, gravada por quem traçou).
        let v = -oct_decode(unpack2x16snorm(h.ray));
        let c = ray_wave_entries_in[j].closure;
        let f = gi_shade_factors(c, h.normal, v);
        let direct = gi_shade_direct(c, h.position, h.normal, v, seed);
        gi_wave_light[4u * j] = vec4f(direct, select(0.0, 1.0, f.translucent));
        gi_wave_light[4u * j + 1u] = vec4f(f.front, 0.0);
        gi_wave_light[4u * j + 2u] = vec4f(f.back, 0.0);
    }
}
