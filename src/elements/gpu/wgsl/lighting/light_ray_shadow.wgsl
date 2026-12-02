// A sombra por raio da luz com sombra pedida que não tem a sombra do método dela (spec 042, T084): a direcional, a
// pontual e a de foco sem vista no atlas das vistas da luz (acima do teto de vistas, ou sem mapa) e a de área sem canal
// do filtro (acima do teto de canais). Um raio por ponto sombreado e por quadro a um ponto da fonte sorteado pelo ponto
// e pelo quadro (`light_source_point`: a média dos quadros é a fração da fonte que se vê) — a mesma sombra que os
// acertos de raio dão a toda luz. A luz que tem a sombra do método dela e a sem sombra pedida (`castShadow` 0), 1.
// Requer: NONE, random, time, cameras, lights, light_source_point, ray_scene, light_shadow_view.

fn light_ray_shadow_visibility(light: u32, p: vec3f, n: vec3f) -> f32 {
    let emitter = lights[light];
    if (emitter.castShadow == 0u) { return 1.0; }
    if (emitter.kind == 3u) {
        if (light_source_shadow_channel(emitter) != 0u) { return 1.0; }
    } else if (light_shadow_view(light) != NONE) {
        return 1.0;
    }
    let far = distance(p, cameras[active_camera.slot].position.xyz);
    var state = random_seed(RANDOM_STREAM_USER + 31u + light, bitcast<u32>(p.x) ^ (bitcast<u32>(p.y) * 0x9E3779B9u)
        ^ (bitcast<u32>(p.z) * 0x85EBCA6Bu), time.frame);
    let aim = light_source_point(emitter, p, vec2f(random_unit(random_next(&state)), random_unit(random_next(&state))));
    if (aim.dist <= 0.0) { return 1.0; }
    let origin = p + n * (1.0e-3 * far + 1.0e-5);
    return select(1.0, 0.0, ray_scene_occluded(origin, aim.l, min(aim.dist, 1.0e6) * 0.999));
}
