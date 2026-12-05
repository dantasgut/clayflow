// A base da luz da imagem do mundo (spec 042, T055), gravada quando a imagem muda: a imagem reduzida a
// `ENVIRONMENT_BASE` — a média de cada texel pelo ângulo sólido, em `ENVIRONMENT_BASE_TAPS`² leituras com filtro —, a
// fonte dos integrais de `environment_prefilter`, sem o serrilhado de um sol de poucos pixels.
// Requer: WORKGROUP_SIZE, constants, environment_light_layout, environment_image, environment_sampler,
// environment_base_out.

@compute @workgroup_size(WORKGROUP_SIZE)
fn environment_base_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= ENVIRONMENT_BASE.x * ENVIRONMENT_BASE.y) { return; }
    let texel = vec2u(i % ENVIRONMENT_BASE.x, i / ENVIRONMENT_BASE.x);
    let size = vec2f(ENVIRONMENT_BASE);
    var sum = vec3f(0.0);
    var weight = 0.0;
    for (var b = 0u; b < ENVIRONMENT_BASE_TAPS; b++) {
        for (var a = 0u; a < ENVIRONMENT_BASE_TAPS; a++) {
            let uv = (vec2f(texel) + (vec2f(f32(a), f32(b)) + 0.5) / f32(ENVIRONMENT_BASE_TAPS)) / size;
            // O ângulo sólido da leitura: o seno da colatitude.
            let w = sin(uv.y * PI);
            sum += w * textureSampleLevel(environment_image, environment_sampler, uv, 0.0).rgb;
            weight += w;
        }
    }
    textureStore(environment_base_out, texel, vec4f(sum / max(weight, 1e-9), 1.0));
}
