// O mar por espectro (spec 050, fase D; Tessendorf, "Simulating ocean water", 2001): a superfície é a soma de ondas
// de todos os números de onda de uma grade, cada uma com a amplitude do espectro de vento e a fase que anda com o
// tempo pela relação de dispersão, somadas por transformada rápida de Fourier. Em `cascades` cascatas de N × N, cada
// uma com um lado de repetição (`lengths`) e a sua faixa de números de onda — as faixas não se sobrepõem, e nenhuma
// energia é contada duas vezes.
//
//   - `ocean_spectrum_main` (quando os parâmetros mudam): a amplitude inicial de cada onda, h₀(k) — um número complexo
//     de distribuição normal com a variância do espectro — e a conjugada da de −k.
//   - `ocean_evolve_main` (a cada quadro): h(k, t) = h₀(k) e^(iωt) + conj(h₀(−k)) e^(−iωt), e os quatro campos que a
//     transformada leva ao espaço — cada um junta dois campos reais (a + i b): o deslocamento horizontal (x, z); a
//     altura e a derivada cruzada do deslocamento; as inclinações (x, z); as derivadas do deslocamento (xx, zz).
//   - `ocean_assemble_main` (depois da transformada): as ondas de cada cascata — o deslocamento (o horizontal já com o
//     fator `choppiness`), a altura, as inclinações e as derivadas do deslocamento horizontal (delas sai o Jacobiano:
//     abaixo de zero a onda dobrou sobre si, a quebra).
//   - `ocean_mip_main` (depois da montagem): a pirâmide de médias de cada cascata.
// A frequência de cada onda é arredondada a um múltiplo de 2π / `repeat`: o mar se repete a cada `repeat` segundos e a
// fase é exata em f32 a qualquer hora.
// Requer: ocean_spectrum, ocean, time, ocean_initial, fft_data (os campos), ocean_waves, WORKGROUP_SIZE.

fn ocean_cmul(a: vec2f, b: vec2f) -> vec2f {
    return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

// O número de onda do índice (ix, iz) da cascata `c`: as frequências negativas na metade de cima da grade.
fn ocean_wave(c: u32, n: u32) -> vec2f {
    let size = ocean.size;
    let half = i32(size / 2u);
    var i = vec2i(i32(n % size), i32(n / size));
    if (i.x >= half) { i.x -= i32(size); }
    if (i.y >= half) { i.y -= i32(size); }
    return vec2f(i) * (TAU / ocean.lengths[c]);
}

// A faixa de números de onda da cascata `c`: da metade do maior número de onda da cascata anterior à metade do maior
// da própria (a última vai até o fim).
fn ocean_band(c: u32) -> vec2f {
    let top = 0.25 * TAU * f32(ocean.size);
    var lo = 0.0;
    if (c > 0u) { lo = top / ocean.lengths[c - 1u]; }
    var hi = 3.0e38;
    if (c + 1u < ocean.cascades) { hi = top / ocean.lengths[c]; }
    return vec2f(lo, hi);
}

fn ocean_hash(v: u32) -> u32 {
    var x = v;
    x ^= x >> 16u;
    x *= 0x7feb352du;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
    x ^= x >> 16u;
    return x;
}

// A amplitude inicial da onda de índice inteiro `i` (colunas, linhas; com sinal) da cascata `c`.
fn ocean_initial_at(c: u32, i: vec2i) -> vec2f {
    let dk = TAU / ocean.lengths[c];
    let k = vec2f(i) * dk;
    let len = length(k);
    let band = ocean_band(c);
    if (len < band.x || len >= band.y || len < 0.5 * dk) { return vec2f(0.0); }
    // Dois números uniformes pela posição da onda, pela cascata e pela semente; daí dois normais (Box–Muller).
    let seed = ocean_hash((bitcast<u32>(i.x) * 0x9e3779b1u) ^ ocean_hash(bitcast<u32>(i.y) + 0x632be5abu) ^ (c * 0x85ebca6bu) ^ ocean.seed);
    let u1 = (f32(ocean_hash(seed) >> 8u) + 1.0) / 16777217.0;
    let u2 = f32(ocean_hash(seed ^ 0xa511e9b3u) >> 8u) / 16777216.0;
    let r = sqrt(-2.0 * log(u1));
    let gauss = vec2f(r * cos(TAU * u2), r * sin(TAU * u2));
    // E|h₀|² = S(k) Δk² / 2: a metade da energia da onda (a outra está na de −k).
    return gauss * sqrt(0.5 * ocean_energy(k)) * dk * 0.7071067811865476;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn ocean_spectrum_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    let per = ocean.size * ocean.size;
    if (i >= ocean.cascades * per) { return; }
    let c = i / per;
    let n = i % per;
    let size = i32(ocean.size);
    var at = vec2i(i32(n % ocean.size), i32(n / ocean.size));
    if (at.x >= size / 2) { at.x -= size; }
    if (at.y >= size / 2) { at.y -= size; }
    let here = ocean_initial_at(c, at);
    let there = ocean_initial_at(c, -at);
    ocean_initial[i] = vec4f(here, there.x, -there.y);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn ocean_evolve_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    let per = ocean.size * ocean.size;
    if (i >= ocean.cascades * per) { return; }
    let c = i / per;
    let n = i % per;
    let k = ocean_wave(c, n);
    let len = length(k);
    var h = vec2f(0.0);
    if (len > 1e-6) {
        // A fase em voltas: a frequência num múltiplo de 2π / repeat, e a fração do período de repetição.
        let turns = round(ocean_dispersion(len, ocean.depth) * ocean.repeat / TAU);
        let phase = TAU * fract(turns * fract(time.elapsed / ocean.repeat));
        let spin = vec2f(cos(phase), sin(phase));
        let start = ocean_initial[i];
        h = ocean_cmul(start.xy, spin) + ocean_cmul(start.zw, vec2f(spin.x, -spin.y));
    }
    let inv = select(0.0, 1.0 / len, len > 1e-6);
    let base = c * 4u * per + n;
    // Dx + i Dz, com D(k) = −i (k / |k|) h.
    fft_data[base] = ocean_cmul(h, vec2f(k.y * inv, -k.x * inv));
    // h + i ∂Dx/∂z.
    fft_data[base + per] = ocean_cmul(h, vec2f(1.0, k.x * k.y * inv));
    // ∂h/∂x + i ∂h/∂z.
    fft_data[base + 2u * per] = ocean_cmul(h, vec2f(-k.y, k.x));
    // ∂Dx/∂x + i ∂Dz/∂z.
    fft_data[base + 3u * per] = ocean_cmul(h, vec2f(k.x * k.x * inv, k.y * k.y * inv));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn ocean_assemble_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    let per = ocean.size * ocean.size;
    if (i >= ocean.cascades * per) { return; }
    let c = i / per;
    let n = i % per;
    let base = c * 4u * per + n;
    let shift = fft_data[base];
    let rise = fft_data[base + per];
    let slope = fft_data[base + 2u * per];
    let stretch = fft_data[base + 3u * per];
    let chop = ocean.choppiness;
    ocean_waves[2u * i] = vec4f(chop * shift.x, rise.x, chop * shift.y, chop * rise.y);
    ocean_waves[2u * i + 1u] = vec4f(slope.x, slope.y, chop * stretch.x, chop * stretch.y);
}

// A pirâmide de cada cascata (depois da montagem): o nível l ≥ 1 tem (N / 2^l)² amostras, cada uma a média do bloco de
// 2^l × 2^l amostras da cascata — as ondas menores que o bloco saem, as maiores ficam. Quem lê a água num ponto escolhe
// o nível pelo tamanho da amostra dele (o pixel, a célula da malha). Os níveis ficam depois das cascatas: por cascata,
// (N² − 1) / 3 amostras, do nível 1 ao último (uma amostra). Em duas passadas, para nenhuma invocação somar mais de
// 256 amostras: os níveis 1 a 4 a partir da cascata (`ocean_mip_main`), os seguintes a partir do nível 4
// (`ocean_mip_top_main`).

// O começo do nível `level` ≥ 1 da cascata `c` no buffer das ondas (em amostras).
fn ocean_mip_start(c: u32, level: u32) -> u32 {
    let per = ocean.size * ocean.size;
    let above = ocean.size >> (level - 1u);
    return 4u * per + c * ((per - 1u) / 3u) + (per - above * above) / 3u;
}

// A amostra `i` da fila dos níveis: (o nível, o índice dentro dele, a cascata, o lado do nível).
fn ocean_mip_place(i: u32) -> vec4u {
    let per = ocean.size * ocean.size;
    let tail = (per - 1u) / 3u;
    var rest = i % tail;
    var level = 1u;
    var side = ocean.size >> 1u;
    // Os níveis em fila, do 1 em diante (o laço acaba no último nível, de uma amostra).
    for (var k = 0u; k < 16u; k++) {
        if (rest < side * side) { break; }
        rest -= side * side;
        level += 1u;
        side = side >> 1u;
    }
    return vec4u(level, rest, i / tail, side);
}

// A média do bloco de `block` × `block` amostras do nível `source` da cascata `c` com o canto em `corner`.
fn ocean_mip_mean(c: u32, source: u32, corner: vec2u, block: u32, out: u32) {
    let per = ocean.size * ocean.size;
    let side = ocean.size >> source;
    var start = c * per;
    if (source > 0u) { start = ocean_mip_start(c, source); }
    var first = vec4f(0.0);
    var second = vec4f(0.0);
    for (var y = 0u; y < block; y++) {
        for (var x = 0u; x < block; x++) {
            let n = 2u * (start + (corner.y + y) * side + corner.x + x);
            first += ocean_waves[n];
            second += ocean_waves[n + 1u];
        }
    }
    let scale = 1.0 / f32(block * block);
    ocean_waves[2u * out] = first * scale;
    ocean_waves[2u * out + 1u] = second * scale;
}

// O nível até o qual a primeira passada vai (os blocos dela têm até 16 × 16 amostras da cascata).
const OCEAN_MIP_SPLIT: u32 = 4u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn ocean_mip_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    let per = ocean.size * ocean.size;
    if (i >= ocean.cascades * ((per - 1u) / 3u)) { return; }
    let place = ocean_mip_place(i);
    if (place.x > OCEAN_MIP_SPLIT) { return; }
    let block = 1u << place.x;
    ocean_mip_mean(place.z, 0u, vec2u(place.y % place.w, place.y / place.w) * block, block, 4u * per + i);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn ocean_mip_top_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    let per = ocean.size * ocean.size;
    if (i >= ocean.cascades * ((per - 1u) / 3u)) { return; }
    let place = ocean_mip_place(i);
    if (place.x <= OCEAN_MIP_SPLIT) { return; }
    let block = 1u << (place.x - OCEAN_MIP_SPLIT);
    ocean_mip_mean(place.z, OCEAN_MIP_SPLIT, vec2u(place.y % place.w, place.y / place.w) * block, block, 4u * per + i);
}
