// A média no tempo da sombra das luzes de área (spec 013, R5; os canais temporais da spec 037): o ponto de mundo de cada
// texel volta à tela do quadro anterior (a vista-projeção de antes), e a média de lá (os quatro texels em volta, só os
// do mesmo ponto) é misturada com o traçado do quadro. A média de antes é levada à faixa do que os vizinhos traçaram
// agora: com a luz ou o que a tapa em movimento, ela acompanha em vez de ficar para trás. Os dois jogos de alvos (as
// quatro primeiras luzes e as outras) passam pela mesma conta; o segundo só com mais de quatro luzes na cena.
// Requer: view_space, cameras, asp; as_traced, as_traced_b, as_point, as_accumulated_prev, as_accumulated_b_prev,
// as_history_prev (leitura); as_accumulated_out, as_accumulated_b_out, as_history_out (escrita).

/** A média de um jogo de alvos no texel (`value`) e os quadros que ela guarda (`age`). */
struct AsAveraged {
    value: vec4f,
    age: f32,
}

/**
 * A média no tempo do jogo `group` (0: as quatro primeiras luzes; 1: as outras) no texel `q`, de ponto de mundo `p`: do
 * traçado do quadro (`traced`) e da média do quadro anterior (`before`).
 */
fn as_average(traced_now: texture_2d<f32>, before: texture_2d<f32>, group: u32, q: vec2i, p: vec3f) -> AsAveraged {
    let dim = vec2i(textureDimensions(traced_now));
    let cam = cameras[active_camera.slot];
    let far = distance(p, cam.position.xyz);
    let near = 0.02 * far + 1.0e-4;
    let traced = textureLoad(traced_now, q, 0);
    // O que os vizinhos (5 × 5, da mesma superfície) traçaram agora: a média e o desvio.
    var m1 = vec4f(0.0);
    var m2 = vec4f(0.0);
    var count = 0.0;
    for (var dy = -2; dy <= 2; dy++) {
        for (var dx = -2; dx <= 2; dx++) {
            let t = clamp(q + vec2i(dx, dy), vec2i(0), dim - 1);
            let tp = textureLoad(as_point, t, 0);
            if (tp.w <= 0.0 || distance(tp.xyz, p) > 8.0 * near) { continue; }
            let v = textureLoad(traced_now, t, 0);
            m1 += v;
            m2 += v * v;
            count += 1.0;
        }
    }
    let mean = m1 / max(count, 1.0);
    let sigma = sqrt(max(m2 / max(count, 1.0) - mean * mean, vec4f(0.0)));
    // O histórico pelo ponto de mundo, na tela do quadro anterior.
    var past = vec4f(0.0);
    var frames = 0.0;
    var weight = 0.0;
    let clip = cam.previousViewProjection * vec4f(p, 1.0);
    if (clip.w > 0.0) {
        let x = ndc_to_uv(clip.xy / clip.w) * vec2f(dim) - 0.5;
        let base = floor(x);
        let f = x - base;
        for (var k = 0u; k < 4u; k++) {
            let o = vec2i(i32(k & 1u), i32(k >> 1u));
            let t = vec2i(base) + o;
            if (any(t < vec2i(0)) || any(t >= dim)) { continue; }
            let h = textureLoad(as_history_prev, t, 0);
            if (h.w <= 0.0 || distance(h.xyz, p) > near) { continue; }
            let w2 = mix(vec2f(1.0) - f, f, vec2f(o));
            let w = w2.x * w2.y;
            past += w * textureLoad(before, t, 0);
            frames += w * h.w;
            weight += w;
        }
    }
    if (weight <= 1.0e-3) { return AsAveraged(mean, 1.0); }
    past /= weight;
    frames /= weight;
    let band = 2.0 * sigma / sqrt(max(count, 1.0)) + vec4f(0.03);
    let kept = clamp(past, mean - band, mean + band);
    // Os quadros da média por luz: a que mudou de lugar ou de tamanho há pouco fica com poucos (o histórico dela
    // não vale mais em lugar nenhum).
    // A mudança da luz vem do estado das fontes da cena (`light_changed`, spec 042), na GPU: `asp.history` =
    // (os quadros da média, os da luz que muda, por quantos quadros depois da última mudança).
    var most = vec4f(max(asp.history.x, 1.0));
    for (var c = 0u; c < 4u; c++) {
        if (4u * group + c >= asp.count) { break; }
        var slot = asp.lights[c];
        if (group == 1u) { slot = asp.lights_b[c]; }
        if (light_changed(slot, u32(asp.history.z))) { most[c] = max(asp.history.y, 1.0); }
    }
    let alpha = max(vec4f(1.0 / (frames + 1.0)), vec4f(1.0) / most);
    return AsAveraged(mix(kept, traced, alpha), min(frames + 1.0, max(max(most.x, most.y), max(most.z, most.w))));
}

@compute @workgroup_size(8, 8)
fn area_shadow_temporal_main(@builtin(global_invocation_id) gid: vec3u) {
    let dim = vec2i(textureDimensions(as_traced));
    if (i32(gid.x) >= dim.x || i32(gid.y) >= dim.y) { return; }
    let q = vec2i(gid.xy);
    let point = textureLoad(as_point, q, 0);
    let second = asp.count > 4u;
    if (point.w <= 0.0) {
        textureStore(as_accumulated_out, q, vec4f(1.0));
        if (second) { textureStore(as_accumulated_b_out, q, vec4f(1.0)); }
        textureStore(as_history_out, q, vec4f(0.0));
        return;
    }
    let first = as_average(as_traced, as_accumulated_prev, 0u, q, point.xyz);
    var age = first.age;
    textureStore(as_accumulated_out, q, first.value);
    if (second) {
        let other = as_average(as_traced_b, as_accumulated_b_prev, 1u, q, point.xyz);
        textureStore(as_accumulated_b_out, q, other.value);
        // Os quadros do texel: os do jogo que guarda menos (o filtro alarga a folga pelo mais curto).
        age = min(age, other.age);
    }
    textureStore(as_history_out, q, vec4f(point.xyz, age));
}
