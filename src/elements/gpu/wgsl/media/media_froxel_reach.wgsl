// O alcance da câmera (spec 041, R21): no fim do quadro, a profundidade mais longe da cena — a menor, com a profundidade
// invertida da spec 044 (o fundo, sem superfície: 0) — cada invocação lê um bloco de `FROXEL_REACH_BLOCK`² pixels, o
// mínimo e o máximo do grupo pela redução em árvore e os do quadro por `atomicMin` e `atomicMax` (um por grupo; o f32 positivo tem a ordem do u32) — e, na invocação final, a distância dela pelo canto da
// tela mais longe (um limite de cima da distância vista) e a decisão do meio contínuo no quadro seguinte: conta com névoa
// dos volumes ou com a profundidade ótica do ar no caminho mais longo (a extinção do meio na câmera × a distância) acima
// de `FROXEL_REACH_TAU` — abaixo dela a luz dele fica abaixo de 0,1 % da do caminho, e os froxels não o refazem (a tabela
// do `Sky` soma tudo). O texel do canal, em `(0, grade.y)`: (alcance, decisão do seguinte, decisão deste, a profundidade
// mais perto da tela — a de NDC, a maior).
// O alcance por coluna da grade (spec 044, L14): cada bloco leva a profundidade mais longe dele à palavra das colunas
// que toca (`FROXEL_REACH_WORDS` + a coluna; o complemento dos bits, para que a palavra limpa — 0 — seja "sem pixel"), e
// `froxel_reach_columns_main` grava em cada texel `(x, y)` a profundidade da vista mais longe da coluna e das vizinhas
// a até `FROXEL_REACH_MARGIN` colunas — o que a leitura filtrada da grade alcança (1,5 coluna), o que a câmera anda num
// quadro com o corte valendo (1 coluna, `media_froxel_frame.wgsl`) e meia coluna para o que se move na cena. As palavras
// das colunas são limpas pelo estágio antes da redução.
// Requer: WORKGROUP_SIZE, froxels, cameras, media_common, media_froxel_state, scene_medium_open,
// froxel_reach_depth_at, froxel_reach_max, froxel_reach_out.

const FROXEL_REACH_TAU: f32 = 1e-3;
/** A distância do fundo (sem superfície). */
const FROXEL_REACH_SKY: f32 = 3.0e38;
/** Lado do bloco de pixels de cada invocação. */
const FROXEL_REACH_BLOCK: u32 = 4u;
/** As palavras da tela inteira (a mais longe, a mais perto); depois delas, uma por coluna da grade. */
const FROXEL_REACH_WORDS: u32 = 4u;
/** Colunas em volta que entram no alcance de cada coluna. */
const FROXEL_REACH_MARGIN: i32 = 3;

/** A distância da câmera, no eixo da vista, da profundidade de NDC `z` (a profundidade da vista dela). */
fn froxel_reach_view_depth(z: f32) -> f32 {
    if (z <= 0.0) { return FROXEL_REACH_SKY; }
    let cam = cameras[active_camera.slot];
    let w = cam.inverseUnjitteredViewProjection * vec4f(0.0, 0.0, z, 1.0);
    return distance(w.xyz / w.w, cam.position.xyz);
}

var<workgroup> froxel_reach_group: array<f32, WORKGROUP_SIZE>;
var<workgroup> froxel_reach_group_near: array<f32, WORKGROUP_SIZE>;

@compute @workgroup_size(WORKGROUP_SIZE)
fn froxel_reach_reduce_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(local_invocation_index) lid: u32,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let size = froxel_reach_depth_size();
    let blocks = (size + FROXEL_REACH_BLOCK - 1u) / FROXEL_REACH_BLOCK;
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // Sem retorno antes das barreiras: a invocação fora da imagem entra com 1 (o mais perto; profundidade invertida, spec
    // 044: o mais longe é o menor).
    var z = 1.0;
    var nearest = 0.0;
    if (i < blocks.x * blocks.y) {
        let base = vec2u(i % blocks.x, i / blocks.x) * FROXEL_REACH_BLOCK;
        for (var k = 0u; k < FROXEL_REACH_BLOCK * FROXEL_REACH_BLOCK; k++) {
            let px = base + vec2u(k % FROXEL_REACH_BLOCK, k / FROXEL_REACH_BLOCK);
            if (all(px < size)) {
                let here = froxel_reach_depth_at(px);
                z = min(z, here);
                nearest = max(nearest, here);
            }
        }
        // As colunas da grade que o bloco toca (até 4): a mais longe do bloco em cada uma (de cima: nunca mais perto).
        let grid = froxels.grid.xy;
        let c0 = min(base * grid / size, grid - 1u);
        let c1 = min(min(base + FROXEL_REACH_BLOCK - 1u, size - 1u) * grid / size, grid - 1u);
        for (var cy = c0.y; cy <= c1.y; cy++) {
            for (var cx = c0.x; cx <= c1.x; cx++) {
                atomicMax(&froxel_reach_max[FROXEL_REACH_WORDS + cx + cy * grid.x], ~bitcast<u32>(z));
            }
        }
    }
    froxel_reach_group[lid] = z;
    froxel_reach_group_near[lid] = nearest;
    workgroupBarrier();
    for (var s = WORKGROUP_SIZE / 2u; s > 0u; s >>= 1u) {
        if (lid < s) {
            froxel_reach_group[lid] = min(froxel_reach_group[lid], froxel_reach_group[lid + s]);
            froxel_reach_group_near[lid] = max(froxel_reach_group_near[lid], froxel_reach_group_near[lid + s]);
        }
        workgroupBarrier();
    }
    if (lid == 0u) {
        atomicMin(&froxel_reach_max[0], bitcast<u32>(froxel_reach_group[0]));
        atomicMax(&froxel_reach_max[1], bitcast<u32>(froxel_reach_group_near[0]));
    }
}

@compute @workgroup_size(1)
fn froxel_reach_final_main() {
    let z = bitcast<f32>(atomicLoad(&froxel_reach_max[0]));
    atomicStore(&froxel_reach_max[0], bitcast<u32>(1.0));
    let cam = cameras[active_camera.slot];
    var d = FROXEL_REACH_SKY;
    if (z > 0.0) {
        // A menor profundidade (a mais longe) nos quatro cantos da tela: a distância até ela no canto mais esticado (de cima).
        d = 0.0;
        for (var k = 0u; k < 4u; k++) {
            let ndc = vec2f(select(-1.0, 1.0, (k & 1u) != 0u), select(-1.0, 1.0, (k & 2u) != 0u));
            let w = cam.inverseUnjitteredViewProjection * vec4f(ndc, z, 1.0);
            d = max(d, distance(w.xyz / w.w, cam.position.xyz));
        }
    }
    let e = scene_medium_open(cam.position.xyz, vec3f(0.0, 1.0, 0.0)).extinction;
    let next = froxels.counts.x > 0u || max(e.r, max(e.g, e.b)) * d > FROXEL_REACH_TAU;
    let now = froxel_medium_state().x;
    let nearest = bitcast<f32>(atomicLoad(&froxel_reach_max[1]));
    atomicStore(&froxel_reach_max[1], 0u);
    textureStore(froxel_reach_out, vec2u(0u, froxels.grid.y),
        vec4f(d, select(0.0, 1.0, next), select(0.0, 1.0, now), nearest));
}

/** O alcance de cada coluna da grade: a profundidade da vista mais longe nela e nas vizinhas (sem pixel: o fundo). */
@compute @workgroup_size(WORKGROUP_SIZE)
fn froxel_reach_columns_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let grid = vec2i(froxels.grid.xy);
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= u32(grid.x * grid.y)) { return; }
    let cell = vec2i(i32(i) % grid.x, i32(i) / grid.x);
    var far = 0xFFFFFFFFu;
    for (var dy = -FROXEL_REACH_MARGIN; dy <= FROXEL_REACH_MARGIN; dy++) {
        for (var dx = -FROXEL_REACH_MARGIN; dx <= FROXEL_REACH_MARGIN; dx++) {
            let c = cell + vec2i(dx, dy);
            if (any(c < vec2i(0)) || any(c >= grid)) { continue; }
            far = min(far, ~atomicLoad(&froxel_reach_max[FROXEL_REACH_WORDS + u32(c.x + c.y * grid.x)]));
        }
    }
    // A coluna sem pixel (a palavra limpa: o complemento é o maior u32): o fundo.
    let z = select(bitcast<f32>(far), 0.0, far == 0xFFFFFFFFu);
    textureStore(froxel_reach_out, vec2u(cell), vec4f(froxel_reach_view_depth(z), 0.0, 0.0, 0.0));
}
