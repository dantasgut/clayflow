// A luz das superfícies emissoras num ponto (spec 042, R9; FR-001a; a sombra, T081): a irradiância que os pontos de luz
// do quadro (`emitters_build.wgsl`, na onda dos acertos de quem ilumina) mandam a uma superfície. A escolha é a regra
// comum (`light_choose`): `RAY_LIGHT_CANDIDATES` pontos sorteados entre os do quadro, cada um pesado pelo que mandaria
// ao ponto sem sombra; ao escolhido, um raio de sombra pela estrutura de raios — a fração da superfície emissora que
// se vê é a média dos quadros.
// A luz de uma superfície emissora chega a quem junta luz por dois caminhos: os pontos de luz daqui e o raio de quem
// junta que a atinge e traz a emissão do acerto. Cada um leva um peso, e os dois somam 1 (`emitter_sampled_weight`):
// longe ou pequena, a superfície fica com os pontos (o raio só a acha por acaso); perto e grande, com o raio (um ponto
// encostado no que ilumina pesaria sem limite). O peso só depende da distância, do cosseno em quem junta e da área que
// emite da instância no quadro — o mesmo dos dois lados.
// Requer: NONE, PI, random, color, octahedral, ray_scene, light_choose, RayWaveEntry, ray_wave_entries_in,
// EMITTER_POINTS_LIMIT e, de quem ilumina, `emitter_points_first` e `emitter_points_count`.

/**
 * A parte da luz de uma superfície emissora de área `area` que os pontos de luz levam a um ponto a `dist` dela, com o
 * cosseno `cos_here` entre a normal de quem junta e a direção dela; o resto (1 − isto) é do raio que a atinge. É a
 * razão entre as chances das duas amostragens com a superfície de frente: d² / (d² + área · cos / π).
 */
fn emitter_sampled_weight(area: f32, dist: f32, cos_here: f32) -> f32 {
    let d2 = dist * dist;
    let reach = area * max(cos_here, 0.0) / PI;
    if (d2 + reach <= 0.0) { return 1.0; }
    return d2 / (d2 + reach);
}

/** A área que emite da instância `instance` no quadro (a tabela de `emitters_lights_main`; 0 além dela). */
fn emitter_instance_area(instance: u32) -> f32 {
    if (instance >= min(emitter_points_count(), EMITTER_POINTS_LIMIT)) { return 0.0; }
    return ray_wave_entries_in[emitter_points_first() + instance].hit.payload.z;
}

/** Um ponto de luz visto do ponto `p` com a normal `n`: a irradiância sem sombra (a parte dos pontos), a direção e a distância. */
struct EmitterSample {
    irradiance: vec3f,
    l: vec3f,
    dist: f32,
}

/** O ponto de luz do registro `at` da onda visto de `p`. */
fn emitter_point_sample(at: u32, p: vec3f, n: vec3f) -> EmitterSample {
    var s: EmitterSample;
    let h = ray_wave_entries_in[at].hit;
    let d = h.position - p;
    let d2 = dot(d, d);
    if (d2 <= 1e-12) { return s; }
    s.dist = sqrt(d2);
    s.l = d / s.dist;
    let face = oct_decode(unpack2x16snorm(h.ray));
    let cos_here = dot(n, s.l);
    let cos_there = -dot(face, s.l);
    if (cos_here <= 0.0 || cos_there <= 0.0) { return s; }
    // Radiância × área × os dois cossenos / d²: a irradiância que a área do ponto manda — a parte que cabe aos pontos.
    s.irradiance = h.albedo.rgb * (h.albedo.a * cos_here * cos_there / d2)
        * emitter_sampled_weight(h.width, s.dist, cos_here);
    return s;
}

/**
 * A irradiância das superfícies emissoras no ponto `p` de normal `n` (com sombra): um ponto de luz escolhido entre os
 * candidatos, vezes o que a escolha pede. 0 sem pontos ou sem emissão no quadro.
 */
fn emitter_irradiance(p: vec3f, n: vec3f, seed: u32) -> vec3f {
    if (emitter_points_count() == 0u) { return vec3f(0.0); }
    let first = emitter_points_first();
    // Os pontos que emitem no quadro, no começo da faixa (`emitters_lights_main`).
    let live = min(u32(ray_wave_entries_in[first].hit.payload.x), EMITTER_POINTS_LIMIT);
    if (live == 0u) { return vec3f(0.0); }
    var choice = light_choice_begin(seed, live);
    for (var k = 0u; k < RAY_LIGHT_CANDIDATES; k++) {
        let i = light_choice_candidate(&choice, k);
        light_choice_offer(&choice, i, luminance(emitter_point_sample(first + i, p, n).irradiance));
    }
    let scale = light_choice_scale(choice);
    if (scale <= 0.0) { return vec3f(0.0); }
    let s = emitter_point_sample(first + choice.light, p, n);
    if (ray_scene_trace(p, s.l, s.dist * 0.999, true, NONE).instance != NONE) { return vec3f(0.0); }
    return s.irradiance * scale;
}
