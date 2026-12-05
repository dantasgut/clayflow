// A sombra da luz de área no desenho (spec 013, R5): a fração do retângulo da luz `light` visível do ponto `p`, lida do
// que o `AreaShadowFlow` calculou no quadro anterior. O ponto de mundo volta à tela daquele quadro (a vista-projeção de
// antes) e os quatro texels em volta entram pelo peso bilinear, só os do mesmo ponto da superfície (o plano da normal
// `n` e a distância): a sombra de um ponto parado não depende do quadro, então a leitura não fica atrás da câmera. Sem
// texel que valha (o que acabou de aparecer, o primeiro quadro, o ponto no ar da névoa) — e na fonte estreita vista do
// ponto, de sombra nítida —, um raio a um ponto da fonte
// sorteado pelo ponto e pelo quadro (spec 042: a média dos quadros é a fração da fonte que se vê, não a sombra dura do
// centro dela). A luz sem canal do filtro (o canal em `source.w`: 0), 1 — a de área com sombra pedida que ficou além do
// teto de canais tem a sombra por raio do `RayShadow` (spec 042, T084; `light_ray_shadow.wgsl`).
// Requer: view_space, random, time, cameras, lights, light_source_point, ray_scene, area_shadow, area_shadow_output,
// area_shadow_output_b, area_shadow_point.

fn light_visibility(light: u32, p: vec3f, n: vec3f) -> f32 {
    let emitter = lights[light];
    if (emitter.kind != 3u || light_source_shadow_channel(emitter) == 0u) { return 1.0; }
    let channel = light_source_shadow_channel(emitter) - 1u;
    let cam = cameras[active_camera.slot];
    let far = distance(p, cam.position.xyz);
    let clip = cam.previousViewProjection * vec4f(p, 1.0);
    var sum = 0.0;
    var weight = 0.0;
    // A fonte estreita vista do ponto (`LIGHT_SOURCE_WIDE`) tem a sombra nítida: o filtro em meia resolução a borraria —
    // vai pelo raio do fim, por pixel.
    let wide = light_source_solid_angle(emitter, p) >= LIGHT_SOURCE_WIDE;
    if (wide && clip.w > 0.0) {
        let dim = vec2i(textureDimensions(area_shadow_output));
        let x = ndc_to_uv(clip.xy / clip.w) * vec2f(dim) - 0.5;
        let base = floor(x);
        let f = x - base;
        for (var k = 0u; k < 4u; k++) {
            let o = vec2i(i32(k & 1u), i32(k >> 1u));
            let t = vec2i(base) + o;
            if (any(t < vec2i(0)) || any(t >= dim)) { continue; }
            let point = textureLoad(area_shadow_point, t, 0);
            if (point.w <= 0.0) { continue; }
            let d = point.xyz - p;
            if (abs(dot(d, n)) > 0.01 * far + 1.0e-4 || length(d) > 0.05 * far + 1.0e-3) { continue; }
            let w2 = mix(vec2f(1.0) - f, f, vec2f(o));
            let w = w2.x * w2.y + 1.0e-4;
            // As quatro primeiras luzes no primeiro jogo de alvos; as outras no segundo.
            var seen = textureLoad(area_shadow_output, t, 0);
            if (channel >= 4u) { seen = textureLoad(area_shadow_output_b, t, 0); }
            sum += w * seen[channel & 3u];
            weight += w;
        }
    }
    if (weight > 0.0) { return sum / weight; }
    var state = random_seed(RANDOM_STREAM_USER + 29u + light, bitcast<u32>(p.x) ^ (bitcast<u32>(p.y) * 0x9E3779B9u)
        ^ (bitcast<u32>(p.z) * 0x85EBCA6Bu), time.frame);
    let aim = light_source_point(emitter, p, vec2f(random_unit(random_next(&state)), random_unit(random_next(&state))));
    if (aim.dist <= 0.0) { return 1.0; }
    let origin = p + n * (1.0e-3 * far + 1.0e-5);
    return select(1.0, 0.0, ray_scene_occluded(origin, aim.l, aim.dist * 0.999));
}
