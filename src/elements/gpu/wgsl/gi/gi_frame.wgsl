// Os parâmetros da iluminação global do quadro, montados na GPU (spec 033, R2/R5; spec 042: nada na CPU por quadro). A
// CPU envia, quando a cena muda, o registro `gi_inputs` (a grade, o espaçamento das sondas, os raios, o ajuste, as
// sondas de tela, o cache) e, em `rays.y`, o quadro do relógio da cena em que a série das sondas começou a contar (a
// contagem de quadros dela é `time.frame − rays.y`: a CPU só reescreve essa base quando a série quebra ou pula um quadro);
// este kernel acrescenta o que muda a cada quadro e grava o registro em `gi_frame`, que o estágio copia para o uniforme
// `gi`:
//   - a célula exata da câmera na grade do mundo da cascata 0 (`cell`) e a câmera em relação ao canto dela
//     (`cellOffset`), e o mesmo na grade do cache de superfície (`cacheCell`, `cacheOffset`) — pela conta inteira de
//     `wide_int`, exata a qualquer distância da origem (spec 044, R4 revisto); as células do quadro são índices globais
//     e as posições delas saem relativas à câmera;
//   - o canto de cada cascata em volta do centro (a câmera ativa, ou o centro da autoria em `cascade0.xyz` com
//     `extra.y` ≠ 0): meia grade antes da célula do centro, no espaçamento da cascata (o dobro a cada uma), contado a
//     partir da célula da câmera na cascata (`cell >> c`);
//   - a primeira sonda do rodízio (`rays.z`) e a rotação dos raios do quadro (um quatérnio uniforme de Shoemake), da
//     contagem de quadros da série;
//   - o tempo simulado (`extra.w`), do relógio.
// Requer: GlobalIllumination, gi_inputs, gi_frame, time, pcg_hash, random_unit, TAU, wide_int.

// (a · b) mod p sem estourar 32 bits (a e b abaixo de 2^17 depois da redução: os produtos parciais ficam abaixo de 2^27).
fn gi_frame_mulmod(a: u32, b: u32, p: u32) -> u32 {
    let x = a % p;
    let y = b % p;
    return ((x * (y >> 9u)) % p * 512u + x * (y & 511u)) % p;
}

// Número em [0, 1) da semente (hash PCG).
fn gi_frame_random(seed: u32) -> f32 {
    return random_unit(pcg_hash(seed));
}

// O canto da cascata `c` (meia grade antes da célula do centro, `center` na cascata 0) contado da célula da câmera
// nela (`cell` na cascata 0): inteiros pequenos.
fn gi_frame_corner(center: vec3i, cell: vec3i, c: u32, half: vec3f, spacing: f32) -> vec4f {
    let k = vec3u(c);
    return vec4f(vec3f((center >> k) - (cell >> k)) - half, spacing * exp2(f32(c)));
}

// O registro do quadro no referencial com a origem em `(eye_block, eye_local)` e as cascatas em volta do ponto `at`
// dele — a câmera da vista: 0 na câmera ativa, a posição dela no referencial nas outras (spec 044, US6); o centro da
// autoria tem a vez, se dado.
fn gi_frame_write(eye_block: vec3i, eye_local: vec3f, at: vec3f) {
    var g = gi_inputs;
    let spacing = g.cascade0.w;
    let cache_size = select(1.0, g.cacheSize.x, g.cacheSize.x > 0.0);
    // A célula exata da câmera nas duas grades do mundo, eixo a eixo (spec 044, R4 revisto).
    var cell = vec3i(0);
    var offset = vec3f(0.0);
    var cache_cell = vec3i(0);
    var cache_offset = vec3f(0.0);
    var center = vec3i(0);
    for (var a = 0u; a < 3u; a++) {
        let p = wi_position(eye_block[a], eye_local[a]);
        let c = wi_cell(p, spacing);
        cell[a] = c.index;
        offset[a] = c.rest;
        let k = wi_cell(p, cache_size);
        cache_cell[a] = k.index;
        cache_offset[a] = k.rest;
        // O centro da autoria vem da cena em f32 absoluto.
        let around = wi_cell(wi_add(p, wi_fixed(at[a], WI_FRAC)), spacing).index;
        center[a] = select(around, wi_cell(wi_fixed(g.cascade0[a], WI_FRAC), spacing).index, g.extra.y != 0.0);
    }
    g.cell = vec4i(cell, 0);
    g.cellOffset = vec4f(offset, 0.0);
    g.cacheCell = vec4i(cache_cell, 0);
    g.cacheOffset = vec4f(cache_offset, 0.0);
    let half = vec3f(g.grid.xyz) * 0.5;
    g.cascade0 = gi_frame_corner(center, cell, 0u, half, spacing);
    g.cascade1 = gi_frame_corner(center, cell, 1u, half, spacing);
    g.cascade2 = gi_frame_corner(center, cell, 2u, half, spacing);
    g.cascade3 = gi_frame_corner(center, cell, 3u, half, spacing);
    // A contagem de quadros da série das sondas (o relógio da cena menos a base dela): o rodízio das sondas
    // atualizadas e a rotação dos raios.
    let n = time.frame - g.rays.y;
    let probes = g.grid.x * g.grid.y * g.grid.z * g.grid.w;
    g.rays = vec4u(g.rays.x, n, gi_frame_mulmod(n, g.rays.w, max(probes, 1u)), g.rays.w);
    let u1 = gi_frame_random(n * 3u + 1u);
    let u2 = gi_frame_random(n * 3u + 2u) * TAU;
    let u3 = gi_frame_random(n * 3u + 3u) * TAU;
    let a = sqrt(1.0 - u1);
    let b = sqrt(u1);
    let q = vec4f(a * sin(u2), a * cos(u2), b * sin(u3), b * cos(u3));
    g.rotation0 = vec4f(1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.y - q.w * q.z), 2.0 * (q.x * q.z + q.w * q.y), 0.0);
    g.rotation1 = vec4f(2.0 * (q.x * q.y + q.w * q.z), 1.0 - 2.0 * (q.x * q.x + q.z * q.z), 2.0 * (q.y * q.z - q.w * q.x), 0.0);
    g.rotation2 = vec4f(2.0 * (q.x * q.z - q.w * q.y), 2.0 * (q.y * q.z + q.w * q.x), 1.0 - 2.0 * (q.x * q.x + q.y * q.y), 0.0);
    g.extra = vec4f(g.extra.xyz, time.simulated);
    gi_frame[0] = g;
}
