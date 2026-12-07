// Sondas da iluminação global (spec 033, R2/R6): mapeamento octaédrico das direções, endereçamento das sondas nas
// cascatas (circular: a célula de mundo de uma sonda é a que tem o seu índice módulo a grade, então a grade acompanha a
// câmera sem perder o histórico das sondas que continuam), posição de mundo (com o deslocamento da relocação),
// coordenadas no atlas dos mapas e a espiral de Fibonacci dos raios.
// Requer: gi (os parâmetros).

/** Texels por lado dos mapas de irradiância/radiância e de visibilidade (sem a borda). */
const GI_IRRADIANCE_TEXELS: u32 = 8u;
const GI_VISIBILITY_TEXELS: u32 = 16u;
/** Sondas por linha da textura das sondas (duas texels por sonda). */
const GI_PROBE_TEXTURE_ROW: u32 = 128u;
/** Módulo da célula guardada na textura das sondas (inteiros exatos em meio-float). */
const GI_CELL_WRAP: i32 = 2048;
/** Estados de sonda. */
const GI_PROBE_ACTIVE: f32 = 0.0;
const GI_PROBE_INSIDE: f32 = 1.0;
const GI_PROBE_NEW: f32 = 2.0;

/**
 * Normal unitária num número de ponto flutuante exato (12 bits por eixo da octaédrica, + 1: nunca 0): o `w` livre da
 * textura das sondas de tela leva a normal delas (uma leitura a menos por sonda no desenho).
 */
fn gi_normal_pack(n: vec3f) -> f32 {
    let q = vec2u(round(clamp(oct_encode(n) * 0.5 + 0.5, vec2f(0.0), vec2f(1.0)) * 4095.0));
    return f32(1u + q.x * 4096u + q.y);
}

fn gi_normal_unpack(w: f32) -> vec3f {
    let v = u32(w) - 1u;
    return oct_decode(vec2f(f32(v / 4096u), f32(v % 4096u)) / 4095.0 * 2.0 - 1.0);
}

/** Direção do centro do texel (i, j) de um mapa de `size` × `size`. */
fn gi_texel_dir(texel: vec2u, size: u32) -> vec3f {
    return oct_decode((vec2f(texel) + 0.5) / f32(size) * 2.0 - 1.0);
}

/** Sondas por cascata. */
fn gi_cascade_probes() -> u32 {
    return gi.grid.x * gi.grid.y * gi.grid.z;
}

/** Sondas em todas as cascatas ativas. */
fn gi_probe_count() -> u32 {
    return gi_cascade_probes() * gi.grid.w;
}

/**
 * Canto (célula de mundo do índice 0, xyz) e espaçamento (w) da cascata. Por `select`, sem desvio: um `switch` com
 * índice dinâmico sobre os campos do uniforme faz o compilador do desenho guardar o uniforme em memória local em todo
 * fragmento — derrubava a ocupação do shader inteiro, mesmo sem chegar à leitura das sondas.
 */
fn gi_cascade(c: u32) -> vec4f {
    return select(select(select(gi.cascade3, gi.cascade2, c == 2u), gi.cascade1, c == 1u), gi.cascade0, c == 0u);
}

/** Índice local na grade (x, y, z) de uma sonda e a cascata. */
fn gi_probe_local(index: u32) -> vec4u {
    let per = gi_cascade_probes();
    let c = index / per;
    let i = index % per;
    let gx = gi.grid.x;
    let gy = gi.grid.y;
    return vec4u(i % gx, (i / gx) % gy, i / (gx * gy), c);
}

/** Índice de uma sonda pela posição local na grade e a cascata. */
fn gi_probe_index(local: vec3u, c: u32) -> u32 {
    return c * gi_cascade_probes() + local.x + local.y * gi.grid.x + local.z * gi.grid.x * gi.grid.y;
}

fn gi_mod(a: vec3i, m: vec3i) -> vec3i {
    return ((a % m) + m) % m;
}

/** Célula reduzida ao módulo da textura das sondas (a grade nunca abrange células que diferem desse módulo). */
fn gi_cell_wrap(cell: vec3i) -> vec3i {
    return ((cell % GI_CELL_WRAP) + GI_CELL_WRAP) % GI_CELL_WRAP;
}

/**
 * A célula da câmera na cascata `c` (spec 044): a da cascata 0 (`gi.cell`, o índice global exato) dividida por 2^c. Os
 * cantos das cascatas (`gi_cascade(c).xyz`) e as coordenadas contínuas de grade (`gi_grid_coord`) contam a partir dela.
 */
fn gi_cascade_root(c: u32) -> vec3i {
    return gi.cell.xyz >> vec3u(c);
}

/** A câmera em relação ao canto da célula `gi_cascade_root(c)` (m): números do tamanho de uma célula da cascata. */
fn gi_cascade_shift(c: u32) -> vec3f {
    let low = gi.cell.xyz - (gi_cascade_root(c) << vec3u(c));
    return vec3f(low) * gi.cascade0.w + gi.cellOffset.xyz;
}

/** Célula de mundo de uma sonda (endereçamento circular a partir do canto da cascata): o índice global. */
fn gi_probe_cell(index: u32) -> vec3i {
    let l = gi_probe_local(index);
    let base = gi_cascade_root(l.w) + vec3i(floor(gi_cascade(l.w).xyz));
    let dims = vec3i(gi.grid.xyz);
    return base + gi_mod(vec3i(l.xyz) - base, dims);
}

/**
 * Posição de mundo da célula de uma sonda (sem o deslocamento): o centro da célula — sondas fora dos planos de
 * múltiplos inteiros do espaçamento, onde as cenas costumam ter chão e paredes.
 */
fn gi_cell_position(cell: vec3i, c: u32) -> vec3f {
    // No referencial da câmera (spec 044): a diferença inteira até a célula dela, depois a fração.
    return (vec3f(cell - gi_cascade_root(c)) + 0.5) * gi_cascade(c).w - gi_cascade_shift(c);
}

/**
 * Coordenada contínua de grade de um ponto (do referencial da câmera) na cascata, contada da célula da câmera
 * (`gi_cascade_root`; a sonda da célula k fica em k): a mesma conta dos cantos das cascatas.
 */
fn gi_grid_coord(p: vec3f, c: u32) -> vec3f {
    return (p + gi_cascade_shift(c)) / gi_cascade(c).w - 0.5;
}

/** Posição local (índice na grade) de uma célula de mundo da cascata. */
fn gi_cell_local(cell: vec3i) -> vec3u {
    return vec3u(gi_mod(cell, vec3i(gi.grid.xyz)));
}

/** Origem do ladrilho de uma sonda no atlas (o texel da borda superior esquerda). */
fn gi_atlas_tile(index: u32, texels: u32) -> vec2u {
    let l = gi_probe_local(index);
    let tile = texels + 2u;
    return vec2u((l.x + l.z * gi.grid.x) * tile, (l.y + l.w * gi.grid.y) * tile);
}

/** uv no atlas de `atlas_size` para a direção `dir` no mapa da sonda. */
fn gi_atlas_uv(index: u32, dir: vec3f, texels: u32, atlas_size: vec2f) -> vec2f {
    let o = oct_encode(normalize(dir)) * 0.5 + 0.5;
    let tex = vec2f(gi_atlas_tile(index, texels)) + 1.0 + o * f32(texels);
    return tex / atlas_size;
}

/** Direção k de n na espiral de Fibonacci esférica. */
fn gi_fibonacci(k: u32, n: u32) -> vec3f {
    let golden = 2.39996322972865;
    let z = 1.0 - (2.0 * f32(k) + 1.0) / f32(n);
    let r = sqrt(max(0.0, 1.0 - z * z));
    let phi = f32(k) * golden;
    return vec3f(r * cos(phi), r * sin(phi), z);
}

/**
 * Primeiro índice da onda dos raios do cache de irradiância nas superfícies (spec 034, T059): depois dos das sondas do
 * mundo.
 */
fn gi_wave_cache_first() -> u32 {
    return gi.rays.w * gi.rays.x;
}

/**
 * Primeiro índice da onda dos pontos de luz do quadro (spec 042, R9): depois dos raios do cache (com ele ligado).
 * `gi.counts.y` pontos no quadro: os sorteados nas superfícies emissoras e, por último, os `gi.counts.w` de luz
 * refletida.
 */
fn gi_wave_emitter_first() -> u32 {
    return gi_wave_cache_first() + select(0u, gi.cache.y * gi.cache.z, gi.cache.w != 0u);
}

/**
 * A marca da cena mudando em `gi.counts.z` (`gi_change_main`): os quadros da resposta ficam abaixo dela.
 */
const GI_CHANGE_SCENE: u32 = 0x10000u;

/**
 * As sondas de tela lançam de novo os raios guardados (a cena mudou há poucos quadros: um objeto pode ter entrado ou
 * saído do caminho deles) em vez de recalcular a luz onde bateram.
 */
fn gi_kept_retrace() -> bool {
    return (gi.counts.z & GI_CHANGE_SCENE) != 0u;
}

/**
 * Primeiro índice da onda dos acertos guardados das sondas de tela (spec 042; `gi_screen_kept`): depois dos pontos das
 * superfícies emissoras e dos de luz refletida de então. Só nos quadros em que uma luz ou a cena mudou
 * (`gi.counts.z`): `gi.screen.w` por sonda de tela, as vagas das extras incluídas.
 */
fn gi_wave_kept_first() -> u32 {
    return gi_wave_then_first() + gi_wave_then_count();
}

/**
 * Os pontos de luz refletida de então (spec 042, `emitters_then_main`), depois dos pontos de luz do quadro: com uma luz
 * mudando e a cena parada, os raios do quadro de há um período do rodízio das sondas de tela (`gi.screen1.x`) lançados
 * de novo das fontes como estão agora — o ponto de luz que um raio guardado escolheu então, com a luz de agora.
 * `gi.counts.w` pontos.
 */
fn gi_wave_then_first() -> u32 {
    return gi_wave_emitter_first() + gi.counts.y;
}

fn gi_wave_then_count() -> u32 {
    return select(0u, gi.counts.w, gi.counts.z != 0u);
}

fn gi_wave_kept_count() -> u32 {
    return select(0u, (gi.screen.x * gi.screen.y + gi.screen1.w) * gi.screen.w, gi.counts.z != 0u);
}

/**
 * Primeiro índice da onda dos raios das sondas de tela (spec 034 T078): uma rodada leva os raios das sondas do mundo do
 * quadro, os do cache (com ele ligado), os pontos das superfícies emissoras, os acertos guardados das sondas de tela
 * (com uma luz mudando) e, por último, os raios das de tela — as vagas das sondas extras vazias no quadro ficam no fim,
 * acima dos registros gravados: abaixo deles todo índice é gravado na rodada (a separação por classe lê todos).
 */
fn gi_wave_screen_first() -> u32 {
    return gi_wave_kept_first() + gi_wave_kept_count();
}

/**
 * vec4f por raio da onda em `gi_wave_light`: a luz direta no acerto (w: 1 com translúcido), os fatores da frente e do
 * verso, a luz das fontes espalhada no trecho (w: o albedo do meio), a irradiância dos pontos de luz na origem do raio
 * (spec 042, R9: só os raios das sondas de tela e do cache, que juntam a luz de uma superfície) e o ponto de luz
 * refletida escolhido nela (x: o índice dele + 1, 0 sem; y: o que multiplica a contribuição dele).
 */
const GI_WAVE_LIGHT_WORDS: u32 = 6u;

/**
 * vec4f por raio da onda em `gi_wave_scatter` (`gi_wave_scatter.wgsl`): a origem e a direção do trecho; o comprimento
 * dele, a normal da origem que junta a luz das superfícies emissoras e a marca dela; no acerto guardado, o ponto de
 * luz refletida escolhido então (x: o índice + 1) e o que multiplicava a contribuição dele (y).
 */
const GI_WAVE_SCATTER_WORDS: u32 = 3u;

/** Os pontos das superfícies emissoras na onda da iluminação global (o que `emitters_build` e `emitters_light` pedem). */
fn emitter_points_first() -> u32 {
    return gi_wave_emitter_first();
}

fn emitter_points_count() -> u32 {
    return gi.counts.y;
}

/**
 * Dos pontos, os de luz refletida (os últimos; spec 042, `emitters_reflected_main`), as luzes do pool que os lançam e o
 * alcance dos raios delas.
 */
fn emitter_points_reflected() -> u32 {
    return gi.counts.w;
}

fn emitter_points_lights() -> u32 {
    return gi.counts.x;
}

fn emitter_points_reach() -> f32 {
    return gi.tuning.w;
}

/** Os pontos de luz refletida de então: o primeiro índice, quantos e de há quantos quadros são os raios deles. */
fn emitter_then_first() -> u32 {
    return gi_wave_then_first();
}

fn emitter_then_count() -> u32 {
    return gi_wave_then_count();
}

fn emitter_then_age() -> u32 {
    return max(gi.screen1.x, 1u);
}

/** O quadro (o sorteio dos pontos) e o tempo simulado (o material no ponto). */
fn emitter_points_frame() -> u32 {
    return gi.rays.y;
}

fn emitter_points_time() -> f32 {
    return gi.extra.w;
}

/** Direção do raio `k` da sonda neste quadro (a espiral girada pela rotação do quadro). */
fn gi_ray_dir(k: u32) -> vec3f {
    let d = gi_fibonacci(k, gi.rays.x);
    return normalize(mat3x3f(gi.rotation0.xyz, gi.rotation1.xyz, gi.rotation2.xyz) * d);
}
