// As faixas da luz da imagem do mundo (spec 042, T055), gravadas quando a imagem muda: por texel de cada faixa de
// `environment_light_out` (as faixas empilhadas na vertical, do tamanho da base), a soma sobre os texels da base — nas
// `ENVIRONMENT_SPECULAR_LEVELS` primeiras, a radiância média num cone em volta da direção do texel (uma gaussiana
// esférica; a abertura da faixa k é `ENVIRONMENT_CONE_MAX` ((k + 1)/níveis)², em radianos); na última, a radiância
// média pelo cosseno (a irradiância sobre π). O ambiente não conhece o material: quem lê converte o lobo dele na
// abertura do cone. As faixas ficam no espaço da imagem (sem o giro nem a intensidade, aplicados na leitura).
// Requer: WORKGROUP_SIZE, constants, environment_light_layout, environment_prefilter_common, environment_base_tex,
// environment_light_out.

@compute @workgroup_size(WORKGROUP_SIZE)
fn environment_light_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let per = ENVIRONMENT_BASE.x * ENVIRONMENT_BASE.y;
    if (i >= per * (ENVIRONMENT_SPECULAR_LEVELS + 1u)) { return; }
    let tile = i / per;
    let local = i % per;
    let texel = vec2u(local % ENVIRONMENT_BASE.x, local / ENVIRONMENT_BASE.x);
    let size = vec2f(ENVIRONMENT_BASE);
    let n = environment_prefilter_dir((vec2f(texel) + 0.5) / size);
    let cone = tile < ENVIRONMENT_SPECULAR_LEVELS;
    // A abertura do cone da faixa: cresce com o quadrado do índice até `ENVIRONMENT_CONE_MAX`.
    let step = f32(tile + 1u) / f32(ENVIRONMENT_SPECULAR_LEVELS);
    let sigma = ENVIRONMENT_CONE_MAX * step * step;
    let sharp = 1.0 / (sigma * sigma);
    var sum = vec3f(0.0);
    var weight = 0.0;
    for (var y = 0u; y < ENVIRONMENT_BASE.y; y++) {
        let v = (f32(y) + 0.5) / size.y;
        let solid = sin(v * PI);
        for (var x = 0u; x < ENVIRONMENT_BASE.x; x++) {
            let l = environment_prefilter_dir(vec2f((f32(x) + 0.5) / size.x, v));
            let nl = dot(n, l);
            var w = solid;
            if (cone) {
                // O cone: uma gaussiana esférica de abertura `sigma` em volta da direção do texel.
                w *= exp((nl - 1.0) * sharp);
            } else {
                // A irradiância: o cosseno, só o hemisfério da normal.
                w *= max(nl, 0.0);
            }
            // O que não pesa não é lido.
            if (w <= 1e-7) { continue; }
            sum += w * textureLoad(environment_base_tex, vec2u(x, y), 0).rgb;
            weight += w;
        }
    }
    textureStore(environment_light_out, vec2u(texel.x, tile * ENVIRONMENT_BASE.y + texel.y),
        vec4f(sum / max(weight, 1e-9), 1.0));
}
