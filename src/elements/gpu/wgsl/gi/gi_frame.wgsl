// Os parâmetros da iluminação global do quadro, montados na GPU (spec 033, R2/R5; spec 042: nada na CPU por quadro). A
// CPU envia, quando a cena muda, o registro `gi_inputs` (a grade, o espaçamento das sondas, os raios, o ajuste, as
// sondas de tela, o cache) e, em `rays.y`, o quadro do relógio da cena em que a série das sondas começou a contar (a
// contagem de quadros dela é `time.frame − rays.y`: a CPU só reescreve essa base quando a série quebra ou pula um quadro);
// este kernel acrescenta o que muda a cada quadro e grava o registro em `gi_frame`, que o estágio copia para o uniforme
// `gi`:
//   - o canto de cada cascata em volta do centro (a câmera ativa, ou o centro da autoria em `cascade0.xyz` com
//     `extra.y` ≠ 0): meia grade antes da célula do centro, no espaçamento da cascata (o dobro a cada uma);
//   - a primeira sonda do rodízio (`rays.z`) e a rotação dos raios do quadro (um quatérnio uniforme de Shoemake), da
//     contagem de quadros da série;
//   - o tempo simulado (`extra.w`), do relógio.
// Requer: GlobalIllumination, gi_inputs, gi_frame, time, pcg_hash, random_unit, TAU.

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

/** Blocos que a câmera pode se afastar da âncora das células antes de ela mudar (spec 044). */
const GI_ANCHOR_REACH: i32 = 4;

// O registro do quadro com as cascatas em volta da câmera em `(eye_block, eye_local)` (o centro da autoria tem a vez, se
// dado). As células contam a partir do canto do bloco da âncora, perto da câmera (spec 044): a do quadro anterior
// (`gi_frame`, antes de reescrevê-lo) enquanto a câmera não se afasta dela mais que o alcance.
fn gi_frame_write(eye_block: vec3i, eye_local: vec3f) {
    var g = gi_inputs;
    let held = gi_frame[0].anchorBlock.xyz;
    let anchor_block = select(eye_block, held, all(abs(eye_block - held) <= vec3i(GI_ANCHOR_REACH)));
    let eye = relative_point(eye_block, eye_local, anchor_block, vec3f(0.0));
    g.anchor = vec4f(eye, 0.0);
    g.anchorBlock = vec4i(anchor_block, 0);
    // O centro da autoria vem da cena em f32 absoluto: no canto da âncora.
    let center = select(eye, g.cascade0.xyz - vec3f(anchor_block) * BLOCK_SIZE, g.extra.y != 0.0);
    let spacing = g.cascade0.w;
    let half = vec3f(g.grid.xyz) * 0.5;
    g.cascade0 = vec4f(floor(center / spacing) - half, spacing);
    g.cascade1 = vec4f(floor(center / (spacing * 2.0)) - half, spacing * 2.0);
    g.cascade2 = vec4f(floor(center / (spacing * 4.0)) - half, spacing * 4.0);
    g.cascade3 = vec4f(floor(center / (spacing * 8.0)) - half, spacing * 8.0);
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
