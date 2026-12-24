// A leitura das ondas do mar (spec 050): a soma das cascatas num ponto do plano (x, z). Cada cascata é uma grade de
// N × N amostras que se repete a cada `lengths[c]` metros; a amostra tem dois `vec4f` — (deslocamento x, altura,
// deslocamento z, ∂Dx/∂z) e (inclinação x, inclinação z, ∂Dx/∂x, ∂Dz/∂z).
// Requer: ocean (os parâmetros), ocean_waves, ocean_spectrum (a variância das inclinações), constants.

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

// Quanto da cascata `c` entra numa amostra de largura `footprint` (m): as ondas mais curtas dela têm L/64 de
// comprimento — com a amostra maior que isso a cascata sai aos poucos (o que a amostra não representa não entra).
fn ocean_cascade_weight(c: u32, footprint: f32) -> f32 {
    let shortest = ocean.lengths[c] / 64.0;
    return 1.0 - smoothstep(0.5 * shortest, 2.0 * shortest, footprint);
}

// As ondas no ponto `xz` do plano, para uma amostra de largura `footprint` (m; 0 = todas as ondas): a soma das
// cascatas. O Jacobiano é o das derivadas somadas.
fn ocean_sample(xz: vec2f, footprint: f32) -> OceanSample {
    var shift = vec3f(0.0);
    var slope = vec2f(0.0);
    var stretch = vec2f(0.0);
    var cross = 0.0;
    for (var c = 0u; c < 4u; c++) {
        if (c >= ocean.cascades) { break; }
        let weight = ocean_cascade_weight(c, footprint);
        if (weight <= 0.0) { continue; }
        let a = ocean_cascade(c, xz, 0u) * weight;
        let b = ocean_cascade(c, xz, 1u) * weight;
        shift += a.xyz;
        slope += b.xy;
        stretch += b.zw;
        cross += a.w;
    }
    return OceanSample(shift, slope, (1.0 + stretch.x) * (1.0 + stretch.y) - cross * cross, stretch);
}

// A variância das inclinações das ondas que uma amostra de largura `footprint` não representa: as das cascatas que
// saíram dela (o que resta de cada uma depois do peso) e as ondas menores que a grade da última cascata, até as
// capilares. É a rugosidade da superfície para essa amostra: o que não vai na normal vai no lobo.
fn ocean_unresolved_slopes(footprint: f32) -> f32 {
    let top = 0.25 * TAU * f32(ocean.size);
    var sum = 0.0;
    var lo = 0.0;
    for (var c = 0u; c < 4u; c++) {
        if (c >= ocean.cascades) { break; }
        // A última cascata vai até o maior número de onda da grade dela.
        let hi = select(2.0, 1.0, c + 1u < ocean.cascades) * top / ocean.lengths[c];
        let weight = ocean_cascade_weight(c, footprint);
        sum += (1.0 - weight * weight) * ocean_slope_variance(lo, hi);
        lo = hi;
    }
    return sum + ocean_slope_variance(lo, OCEAN_CAPILLARY);
}

// A normal da superfície do mar no ponto `xz` (o ponto do plano antes do deslocamento horizontal), para uma amostra
// de largura `footprint`: as inclinações corrigidas pelo deslocamento.
fn ocean_normal(xz: vec2f, footprint: f32) -> vec3f {
    let s = ocean_sample(xz, footprint);
    return normalize(vec3f(-s.slope.x / max(0.1, 1.0 + s.stretch.x), 1.0, -s.slope.y / max(0.1, 1.0 + s.stretch.y)));
}
