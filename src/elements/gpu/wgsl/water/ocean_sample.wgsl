// A leitura das ondas do mar (spec 050): a soma das cascatas num ponto do plano (x, z). Cada cascata é uma grade de
// N × N amostras que se repete a cada `lengths[c]` metros — lida com a mistura que tira a repetição (`ocean_blend`); a amostra tem dois `vec4f` — (deslocamento x, altura,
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

// A amostra `word` (0 ou 1) de índice `i` do nível `level` da pirâmide da cascata `c`, com repetição: o nível 0 é a
// cascata; os seguintes ficam depois das cascatas (`ocean_mip_main`).
fn ocean_wave_at(c: u32, level: u32, i: vec2i, word: u32) -> vec4f {
    let side = ocean.size >> level;
    let size = i32(side);
    let q = vec2u((i % size + vec2i(size)) % size);
    let per = ocean.size * ocean.size;
    if (level == 0u) { return ocean_waves[2u * (c * per + q.y * side + q.x) + word]; }
    let above = ocean.size >> (level - 1u);
    let start = 4u * per + c * ((per - 1u) / 3u) + (per - above * above) / 3u;
    return ocean_waves[2u * (start + q.y * side + q.x) + word];
}

// A amostra `word` do nível `level` da cascata `c` no ponto `xz`, com interpolação bilinear: a amostra j do nível é a
// média das amostras j · 2^l a (j + 1) · 2^l − 1 da cascata, e fica no meio delas.
fn ocean_tile_level(c: u32, xz: vec2f, word: u32, level: u32) -> vec4f {
    let block = f32(1u << level);
    let g = (xz / ocean.lengths[c] * f32(ocean.size) - vec2f(0.5 * (block - 1.0))) / block;
    let base = floor(g);
    let f = g - base;
    let i = vec2i(base);
    return mix(
        mix(ocean_wave_at(c, level, i, word), ocean_wave_at(c, level, i + vec2i(1, 0), word), f.x),
        mix(ocean_wave_at(c, level, i + vec2i(0, 1), word), ocean_wave_at(c, level, i + vec2i(1, 1), word), f.x),
        f.y,
    );
}

// O nível da pirâmide da cascata `c` para uma amostra de largura `footprint` (m): 0 enquanto a amostra é menor que o
// espaçamento da cascata; depois, um nível a cada vez que ela dobra (meio nível adiante: as ondas com menos de três
// amostras por comprimento de onda já saem).
fn ocean_lod(c: u32, footprint: f32) -> f32 {
    let spacing = ocean.lengths[c] / f32(ocean.size);
    return max(log2(max(footprint, 1e-9) / spacing) + 0.5, 0.0);
}

// A amostra `word` da cascata `c` no ponto `xz`, no nível `lod` (entre dois níveis, a mistura deles).
fn ocean_tile(c: u32, xz: vec2f, word: u32, lod: f32) -> vec4f {
    let level = u32(floor(lod));
    let near = ocean_tile_level(c, xz, word, level);
    let between = lod - f32(level);
    if (between <= 0.0) { return near; }
    return mix(near, ocean_tile_level(c, xz, word, level + 1u), between);
}

// O lado dos triângulos da mistura, em lados da cascata.
const OCEAN_BLEND_SIDE: f32 = 0.4;

// O deslocamento (em frações do lado da cascata, nos 16 bits baixos e altos) do vértice `v` da rede de triângulos.
fn ocean_blend_hash(v: vec2i, c: u32) -> u32 {
    var x = bitcast<u32>(v.x) * 0x9e3779b1u + bitcast<u32>(v.y) * 0x85ebca6bu + c * 0xc2b2ae35u + ocean.seed;
    x ^= x >> 16u;
    x *= 0x7feb352du;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
    x ^= x >> 16u;
    return x;
}

// A mistura que tira a repetição da cascata `c` no ponto `xz` (Heitz & Neyret, "High-performance by-example noise
// using a histogram-preserving blending operator", 2018): o plano é coberto por triângulos de lado 0,4 do lado da
// cascata; cada vértice da rede tem a grade da cascata deslocada de um jeito próprio; o ponto mistura as três grades
// dos vértices do triângulo dele pelos pesos baricêntricos, divididos pela raiz da soma dos quadrados — a soma de
// campos de ondas de média zero com esses pesos tem a mesma variância de um só. O mar tem o mesmo espectro e não se
// repete em distância nenhuma. Devolve os três deslocamentos (xy, m) e os pesos (z) já divididos.
fn ocean_blend(c: u32, xz: vec2f) -> mat3x3f {
    let length = ocean.lengths[c];
    let s = xz / (OCEAN_BLEND_SIDE * length);
    // A rede de triângulos: o plano inclinado para uma grade de quadrados, cada um cortado pela diagonal.
    let skewed = s + vec2f((s.x + s.y) * 0.3660254037844386);
    let cell = floor(skewed);
    let f = skewed - cell;
    let corner = vec2i(cell);
    let second = select(vec2i(0, 1), vec2i(1, 0), f.x > f.y);
    let w = vec3f(1.0 - max(f.x, f.y), abs(f.x - f.y), min(f.x, f.y));
    let scale = inverseSqrt(dot(w, w));
    let h0 = ocean_blend_hash(corner, c);
    let h1 = ocean_blend_hash(corner + second, c);
    let h2 = ocean_blend_hash(corner + vec2i(1, 1), c);
    let unit = length / 65536.0;
    return mat3x3f(
        vec3f(f32(h0 & 0xffffu) * unit, f32(h0 >> 16u) * unit, w.x * scale),
        vec3f(f32(h1 & 0xffffu) * unit, f32(h1 >> 16u) * unit, w.y * scale),
        vec3f(f32(h2 & 0xffffu) * unit, f32(h2 >> 16u) * unit, w.z * scale),
    );
}

// A amostra `word` da cascata `c` no ponto `xz`, no nível `lod`, com a mistura `blend` (`ocean_blend`).
fn ocean_cascade(c: u32, xz: vec2f, word: u32, lod: f32, blend: mat3x3f) -> vec4f {
    return blend[0].z * ocean_tile(c, xz + blend[0].xy, word, lod)
        + blend[1].z * ocean_tile(c, xz + blend[1].xy, word, lod)
        + blend[2].z * ocean_tile(c, xz + blend[2].xy, word, lod);
}

// As ondas no ponto `xz` do plano, para uma amostra de largura `footprint` (m; 0 = todas as ondas): a soma das
// cascatas, cada uma lida no nível da pirâmide dela que a amostra representa — as ondas menores que a amostra ficam de
// fora. O Jacobiano é o das derivadas somadas.
fn ocean_sample(xz: vec2f, footprint: f32) -> OceanSample {
    var shift = vec3f(0.0);
    var slope = vec2f(0.0);
    var stretch = vec2f(0.0);
    var cross = 0.0;
    // O último nível (uma amostra: a média da cascata inteira) é zero: a cascata saiu.
    let last = log2(f32(ocean.size));
    for (var c = 0u; c < 4u; c++) {
        if (c >= ocean.cascades) { break; }
        let lod = ocean_lod(c, footprint);
        if (lod >= last) { continue; }
        let blend = ocean_blend(c, xz);
        let a = ocean_cascade(c, xz, 0u, lod, blend);
        let b = ocean_cascade(c, xz, 1u, lod, blend);
        shift += a.xyz;
        slope += b.xy;
        stretch += b.zw;
        cross += a.w;
    }
    return OceanSample(shift, slope, (1.0 + stretch.x) * (1.0 + stretch.y) - cross * cross, stretch);
}

// A variância das inclinações das ondas que uma amostra de largura `footprint` não representa: as de comprimento
// menor que ~3 amostras (o que a pirâmide tirou) e, sempre, as menores que a grade da última cascata, até as
// capilares. É a rugosidade da superfície para essa amostra: o que não vai na normal vai no lobo.
fn ocean_unresolved_slopes(footprint: f32) -> f32 {
    // O maior número de onda da grade da última cascata.
    let finest = PI * f32(ocean.size) / ocean.lengths[ocean.cascades - 1u];
    let seen = min(finest, 2.0 / max(footprint, 1e-9));
    return ocean_slope_variance(seen, OCEAN_CAPILLARY);
}

// O deslocamento da superfície no ponto `xz` (a primeira palavra de cada cascata, somada): (x, altura sobre o nível, z).
// É o que a malha pede — metade das leituras de `ocean_sample`.
fn ocean_displacement(xz: vec2f, footprint: f32) -> vec3f {
    var sum = vec3f(0.0);
    let last = log2(f32(ocean.size));
    for (var c = 0u; c < 4u; c++) {
        if (c >= ocean.cascades) { break; }
        let lod = ocean_lod(c, footprint);
        if (lod >= last) { continue; }
        sum += ocean_cascade(c, xz, 0u, lod, ocean_blend(c, xz)).xyz;
    }
    return sum;
}

// As inclinações e as derivadas do deslocamento horizontal no ponto `xz` (a segunda palavra de cada cascata, somada):
// (∂h/∂x, ∂h/∂z, ∂Dx/∂x, ∂Dz/∂z). É o que a normal pede — metade das leituras de `ocean_sample`.
fn ocean_slopes(xz: vec2f, footprint: f32) -> vec4f {
    var sum = vec4f(0.0);
    let last = log2(f32(ocean.size));
    for (var c = 0u; c < 4u; c++) {
        if (c >= ocean.cascades) { break; }
        let lod = ocean_lod(c, footprint);
        if (lod >= last) { continue; }
        sum += ocean_cascade(c, xz, 1u, lod, ocean_blend(c, xz));
    }
    return sum;
}

// A normal da superfície do mar no ponto `xz` (o ponto do plano antes do deslocamento horizontal), para uma amostra
// de largura `footprint`: as inclinações corrigidas pelo deslocamento.
fn ocean_normal(xz: vec2f, footprint: f32) -> vec3f {
    let s = ocean_slopes(xz, footprint);
    return normalize(vec3f(-s.x / max(0.1, 1.0 + s.z), 1.0, -s.y / max(0.1, 1.0 + s.w)));
}
