// A leitura das ondas do mar (spec 050): a soma das cascatas num ponto do plano (x, z). Cada cascata é uma grade de
// N × N amostras que se repete a cada `lengths[c]` metros; a amostra tem dois `vec4f` — (deslocamento x, altura,
// deslocamento z, ∂Dx/∂z) e (inclinação x, inclinação z, ∂Dx/∂x, ∂Dz/∂z).
// Requer: ocean (os parâmetros), ocean_waves.

struct OceanSample {
    // O deslocamento do ponto da superfície: (x, altura, z), em metros; a altura é acima do nível do mar.
    displacement: vec3f,
    // As inclinações da altura: (∂h/∂x, ∂h/∂z).
    slope: vec2f,
    // O Jacobiano do deslocamento horizontal: abaixo de zero a onda dobrou sobre si (a quebra).
    jacobian: f32,
    // As derivadas do deslocamento horizontal: (∂Dx/∂x, ∂Dz/∂z).
    stretch: vec2f,
}

fn ocean_wave_at(c: u32, i: vec2i, word: u32) -> vec4f {
    let size = i32(ocean.size);
    let q = vec2u((i % size + vec2i(size)) % size);
    return ocean_waves[2u * (c * ocean.size * ocean.size + q.y * ocean.size + q.x) + word];
}

// A amostra `word` (0 ou 1) da cascata `c` no ponto `xz`, com interpolação bilinear e repetição.
fn ocean_cascade(c: u32, xz: vec2f, word: u32) -> vec4f {
    let g = xz / ocean.lengths[c] * f32(ocean.size);
    let base = floor(g);
    let f = g - base;
    let i = vec2i(base);
    return mix(
        mix(ocean_wave_at(c, i, word), ocean_wave_at(c, i + vec2i(1, 0), word), f.x),
        mix(ocean_wave_at(c, i + vec2i(0, 1), word), ocean_wave_at(c, i + vec2i(1, 1), word), f.x),
        f.y,
    );
}

// As ondas no ponto `xz` do plano: a soma das cascatas. O Jacobiano é o das derivadas somadas.
fn ocean_sample(xz: vec2f) -> OceanSample {
    var shift = vec3f(0.0);
    var slope = vec2f(0.0);
    var stretch = vec2f(0.0);
    var cross = 0.0;
    for (var c = 0u; c < 4u; c++) {
        if (c >= ocean.cascades) { break; }
        let a = ocean_cascade(c, xz, 0u);
        let b = ocean_cascade(c, xz, 1u);
        shift += a.xyz;
        slope += b.xy;
        stretch += b.zw;
        cross += a.w;
    }
    return OceanSample(shift, slope, (1.0 + stretch.x) * (1.0 + stretch.y) - cross * cross, stretch);
}

// A altura da água acima do nível do mar no ponto `xz` (sem desfazer o deslocamento horizontal).
fn ocean_height(xz: vec2f) -> f32 {
    var h = 0.0;
    for (var c = 0u; c < 4u; c++) {
        if (c >= ocean.cascades) { break; }
        h += ocean_cascade(c, xz, 0u).y;
    }
    return h;
}
