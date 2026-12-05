// A imagem do mundo como fonte de luz (spec 042, T055): a irradiância e a radiância média num cone, lidas das
// faixas preparadas na GPU (`environment_prefilter`), com o giro e a intensidade da imagem.
// Requer: constants, environment, environment_map, environment_light_tex, environment_sampler,
// environment_light_layout.

/** O texel da faixa `tile` na direção `dir` (sem a intensidade): a linha presa dentro da faixa, a coluna dá a volta. */
fn environment_light_tile(dir: vec3f, tile: u32) -> vec3f {
    let d = normalize(dir);
    let u = fract(atan2(d.x, -d.z) / (2.0 * PI) + 0.5 + environment.yaw / (2.0 * PI));
    let rows = f32(ENVIRONMENT_BASE.y);
    let v = clamp(acos(clamp(d.y, -1.0, 1.0)) / PI, 0.5 / rows, 1.0 - 0.5 / rows);
    let tiles = f32(ENVIRONMENT_SPECULAR_LEVELS + 1u);
    return textureSampleLevel(environment_light_tex, environment_sampler, vec2f(u, (f32(tile) + v) / tiles), 0.0).rgb;
}

/** A radiância média pelo cosseno em volta de `n` (a irradiância sobre π). */
fn environment_irradiance(n: vec3f) -> vec3f {
    return environment_light_tile(n, ENVIRONMENT_SPECULAR_LEVELS) * environment_gain();
}

/**
 * A radiância média no cone de abertura `angle` (rad; a largura de uma gaussiana esférica) em volta de `dir`: entre a
 * imagem nítida (0) e a primeira faixa, e depois entre duas faixas vizinhas. Quem lê converte o lobo do material na
 * abertura (`closure_lobe_angle`).
 */
fn environment_cone(dir: vec3f, angle: f32) -> vec3f {
    let f = sqrt(clamp(angle / ENVIRONMENT_CONE_MAX, 0.0, 1.0)) * f32(ENVIRONMENT_SPECULAR_LEVELS);
    if (f < 1.0) {
        return mix(environment_radiance(dir), environment_light_tile(dir, 0u) * environment_gain(), f);
    }
    let k = min(u32(floor(f)), ENVIRONMENT_SPECULAR_LEVELS - 1u);
    let lower = environment_light_tile(dir, k - 1u);
    let upper = environment_light_tile(dir, k);
    return mix(lower, upper, clamp(f - f32(k), 0.0, 1.0)) * environment_gain();
}
