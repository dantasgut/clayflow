// Malha adaptativa de uma superfície paramétrica (spec 010): a grade é dividida em P × Q retalhos e cada um ganha um
// nível l (2^l segmentos por lado) pela curvatura (erro de corda κ·h²/8 abaixo da tolerância) e pelo tamanho na tela
// (fração da altura da imagem vista da câmera ativa). Um orçamento de triângulos rebaixa todos os níveis por um viés
// comum. Sem frestas por construção: cada aresta usa o menor nível dos dois retalhos e os vértices de borda acima dele
// colapsam sobre o vértice par anterior — os dois lados avaliam o mesmo (u, v) diádico, o mesmo ponto bit a bit
// (triângulos degenerados são inofensivos). Tudo na GPU, sem leitura de volta: o desenho usa o registro indireto da
// geometria (contagem de índices e de vértices do arame).
//
// Passadas: `surface_adapt_level_main` (um por retalho; histograma dos níveis), `surface_adapt_budget_main` (uma
// thread: o viés), `surface_adapt_scan_main` (um grupo: bases de vértices, índices e arestas por retalho; totais no
// registro indireto) e `surface_adapt_emit_main` (um por vértice possível: vértice, geometria diferencial, índices e
// arestas das células).
// Com `DisplacementFunction` (spec 011), os vértices são os deslocados (`surface_displaced_at`), com o passo da malha
// de cada um como largura do filtro; a geometria diferencial é a da superfície sem o deslocamento.
// As vistas além da câmera ativa (spec 041, R20; `adapt.view` = 1) usam o orçamento, os prefixos e a emissão daqui com
// o nível pelo critério da vista (`surface_adapt_view.wgsl`): a emissão só refaz os retalhos marcados (`.w` = 1 depois
// da marcação da vista), sem geometria diferencial nem arame. A palavra `.x` do retalho guarda o nível efetivo (bits
// 0–7) e o pedido antes do viés (bits 8–15).
// Requer: structs SurfaceParams, SurfaceDiff, SurfaceAdaptParams, CameraMatrices, WorldTransform; surface_displaced_at;
// surface_jet; surface_forms (os registros das funções `surface` e `space` chegam com os módulos delas).

const ADAPT_NONE: u32 = NONE;
// Posição do viés no histograma (os níveis ocupam 0..7).
const ADAPT_BIAS: u32 = 15u;

// (u, v) no domínio de um ponto do retalho (pi, qi) em frações (fu, fv) do retalho; (su, sv) normalizados.
struct AdaptUv {
    u: f32,
    v: f32,
    su: f32,
    sv: f32,
}

fn adapt_uv(pi: u32, qi: u32, fu: f32, fv: f32) -> AdaptUv {
    let su = (f32(pi) + fu) / f32(adapt.patches_u);
    let sv = (f32(qi) + fv) / f32(adapt.patches_v);
    return AdaptUv(
        mix(surface_params.u0, surface_params.u1, su),
        mix(surface_params.v0, surface_params.v1, sv),
        su,
        sv,
    );
}

// Geometria diferencial com o recuo dos polos (como na malha uniforme).
fn adapt_forms(uv: AdaptUv, data: SurfaceFnParams) -> SurfaceDiff {
    var forms = surface_forms(surface_jet(uv.u, uv.v, time.simulated, data));
    if (forms.metric.w == 0.0) {
        let inward = select(-1.0, 1.0, uv.sv < 0.5) * sign(surface_params.v1 - surface_params.v0);
        forms = surface_forms(surface_jet(uv.u, uv.v + inward * surface_params.h_v, time.simulated, data));
    }
    return forms;
}

// Matriz de mundo da superfície (identidade sem `Transform` ou antes do primeiro quadro).
fn adapt_world() -> mat4x4f {
    let identity = mat4x4f(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(0.0, 0.0, 0.0, 1.0));
    if (adapt.transform_slot == ADAPT_NONE) { return identity; }
    let w = adapt_worlds[adapt.transform_slot].world;
    if (w[3][3] == 0.0) { return identity; }
    return w;
}

// Segmentos por lado que o retalho `idx` pede pela curvatura (erro de corda abaixo de `adapt.tolerance`) e, com a câmera
// do slot `camera_slot` (`ADAPT_NONE`: sem câmera), pelo tamanho na imagem dela (fração `adapt.screen` da altura).
fn adapt_camera_segments(idx: u32, camera_slot: u32) -> f32 {
    let pi = idx % adapt.patches_u;
    let qi = idx / adapt.patches_u;
    let data = surface_fn_params(surface_params.record_slot);
    let up = vec3f(0.0, 1.0, 0.0);
    let t = time.simulated;
    var kappa = 0.0;
    var corners: array<vec3f, 4>;
    // O passo do retalho inteiro: o relevo mais fino que ele não entra na medida do tamanho.
    let patch_spacing = vec2f(1.0 / f32(adapt.patches_u), 1.0 / f32(adapt.patches_v));
    let fus = array<f32, 4>(0.0, 1.0, 0.0, 1.0);
    let fvs = array<f32, 4>(0.0, 0.0, 1.0, 1.0);
    for (var c = 0u; c < 4u; c++) {
        let uv = adapt_uv(pi, qi, fus[c], fvs[c]);
        corners[c] = surface_displaced_at(uv.u, uv.v, uv.su, uv.sv, patch_spacing, t, data, up).position;
        let f = adapt_forms(uv, data).curvature;
        kappa = max(kappa, max(abs(f.z), abs(f.w)));
    }
    let mid = adapt_uv(pi, qi, 0.5, 0.5);
    let center = surface_displaced_at(mid.u, mid.v, mid.su, mid.sv, patch_spacing, t, data, up).position;
    let fc = adapt_forms(mid, data).curvature;
    kappa = max(kappa, max(abs(fc.z), abs(fc.w)));
    let size = max(
        max(distance(corners[0], corners[1]), distance(corners[2], corners[3])),
        max(distance(corners[0], corners[2]), distance(corners[1], corners[3])),
    );
    let w = adapt_world();
    let scale = max(max(length(w[0].xyz), length(w[1].xyz)), length(w[2].xyz));
    let world_size = size * scale;
    // Erro de corda: n ≥ L·√(κ/(8τ)) com κ em mundo (κ local / escala).
    var n = world_size * sqrt(kappa / max(scale, 1e-12) / (8.0 * max(adapt.tolerance, 1e-9)));
    if (camera_slot != ADAPT_NONE) {
        var block = vec4i(0);
        if (adapt.transform_slot != ADAPT_NONE) { block = adapt_worlds[adapt.transform_slot].block; }
        // A malha é uma só para todas as vistas do quadro (spec 044, US6): o maior detalhe pedido entre a câmera dada
        // e as outras câmeras desenhadas numa vista (`shift.w`, do estágio da câmera).
        let cameras = min(arrayLength(&adapt_cameras), ADAPT_VIEW_CAMERAS);
        for (var s = 0u; s < cameras; s++) {
            let cam = adapt_cameras[s];
            if (s != camera_slot && cam.shift.w < 0.5) { continue; }
            // O centro no referencial da câmera (spec 044): a matriz pela diferença exata de blocos.
            let center_world = (world_relative(w, block, cam.block, cam.origin.xyz) * vec4f(center, 1.0)).xyz;
            let d = max(distance(center_world, cam.position.xyz) - 0.5 * world_size, 1e-3);
            // Fração da altura da imagem que o retalho ocupa: tamanho / distância · cot(fov/2) / 2.
            let fraction = world_size / d * cam.projection[1][1] * 0.5;
            n = max(n, fraction / max(adapt.screen, 1e-6));
        }
    }
    return max(n, 1.0);
}

/** Câmeras do pool que a escolha do nível percorre (teto constante): as das vistas do quadro. */
const ADAPT_VIEW_CAMERAS: u32 = 16u;

// Nível para `n` segmentos por lado (o menor com 2^l ≥ n), até o máximo; `n` não finito: o máximo.
fn adapt_level_of(n: f32, fallback: u32) -> u32 {
    if (n == n) {
        return min(u32(ceil(log2(min(n, exp2(f32(adapt.max_level)))) - 1e-4)), adapt.max_level);
    }
    return fallback;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn surface_adapt_level_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let idx = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let count = adapt.patches_u * adapt.patches_v;
    if (idx >= count) { return; }
    var level = adapt.max_level;
    if (adapt.force_max == 0u) {
        // Sem câmera na cena: só a curvatura (com ela, `surface_adapt_camera_level_main`).
        level = adapt_level_of(adapt_camera_segments(idx, ADAPT_NONE), level);
    }
    adapt_patches[idx] = vec4u(level, 0u, 0u, 0u);
    atomicAdd(&adapt_hist[level], 1u);
}

// Triângulos de um retalho no nível l.
fn adapt_tris(l: u32) -> u32 {
    return 2u << (2u * l);
}

@compute @workgroup_size(1)
fn surface_adapt_budget_main() {
    var bias = 0u;
    if (adapt.force_max == 0u) {
        bias = adapt.max_level;
        for (var b = 0u; b <= adapt.max_level; b++) {
            var total = 0u;
            for (var l = 0u; l <= adapt.max_level; l++) {
                total += atomicLoad(&adapt_hist[l]) * adapt_tris(select(0u, l - b, l > b));
            }
            if (total <= adapt.budget) {
                bias = b;
                break;
            }
        }
    }
    atomicStore(&adapt_hist[ADAPT_BIAS], bias);
}

// Vértices, índices e índices de arestas de um retalho no nível l.
fn adapt_counts(l: u32) -> vec3u {
    let n = 1u << l;
    return vec3u((n + 1u) * (n + 1u), 6u * n * n, 6u * n * n + 4u * n);
}

var<workgroup> adapt_sums: array<vec3u, 256>;

@compute @workgroup_size(256)
fn surface_adapt_scan_main(@builtin(local_invocation_index) t: u32) {
    let count = adapt.patches_u * adapt.patches_v;
    let per = (count + 255u) / 256u;
    let start = t * per;
    let stop = min(start + per, count);
    let bias = atomicLoad(&adapt_hist[ADAPT_BIAS]);
    var own = vec3u(0u);
    for (var i = start; i < stop; i++) {
        let l = adapt_patches[i].x & 0xFFu;
        own += adapt_counts(select(0u, l - bias, l > bias));
    }
    adapt_sums[t] = own;
    workgroupBarrier();
    // Soma de prefixos (Hillis-Steele) inclusiva sobre as 256 somas.
    for (var offset = 1u; offset < 256u; offset = offset << 1u) {
        var add = vec3u(0u);
        if (t >= offset) { add = adapt_sums[t - offset]; }
        workgroupBarrier();
        adapt_sums[t] += add;
        workgroupBarrier();
    }
    var base = adapt_sums[t] - own;
    for (var i = start; i < stop; i++) {
        let l = adapt_patches[i].x & 0xFFu;
        let le = select(0u, l - bias, l > bias);
        adapt_patches[i] = vec4u(le | (l << 8u), base.x, base.y, base.z);
        base += adapt_counts(le);
    }
    if (t == 255u) {
        let total = adapt_sums[255];
        // Indexado: contagem, instâncias, primeiro índice, vértice base, primeira instância.
        adapt_draw[0] = total.y;
        adapt_draw[1] = 1u;
        adapt_draw[2] = 0u;
        adapt_draw[3] = 0u;
        adapt_draw[4] = 0u;
        // Arame (não indexado): um quad (6 vértices) por aresta.
        adapt_draw[5] = 3u * total.z;
        adapt_draw[6] = 1u;
        adapt_draw[7] = 0u;
        adapt_draw[8] = 0u;
        adapt_draw[9] = 0u;
    }
}

// Nível do retalho vizinho (com volta nos domínios periódicos); fora do domínio, o próprio.
fn adapt_neighbor(pi: i32, qi: i32, own: u32) -> u32 {
    var p = pi;
    var q = qi;
    let pu = i32(adapt.patches_u);
    let pv = i32(adapt.patches_v);
    if (p < 0 || p >= pu) {
        if (adapt.periodic_u == 0u) { return own; }
        p = (p + pu) % pu;
    }
    if (q < 0 || q >= pv) {
        if (adapt.periodic_v == 0u) { return own; }
        q = (q + pv) % pv;
    }
    return adapt_patches[u32(q) * adapt.patches_u + u32(p)].x & 0xFFu;
}

// O retalho (pi, qi) existe (dentro do domínio, ou com a volta dos periódicos)?
fn adapt_inside(pi: i32, qi: i32) -> bool {
    let in_u = (pi >= 0 && pi < i32(adapt.patches_u)) || adapt.periodic_u != 0u;
    let in_v = (qi >= 0 && qi < i32(adapt.patches_v)) || adapt.periodic_v != 0u;
    return in_u && in_v;
}

// Índice colapsado sobre o múltiplo de 2^(l − e) anterior (aresta de nível e < l).
fn adapt_snap(i: u32, l: u32, e: u32) -> u32 {
    let s = 1u << (l - min(l, e));
    return (i / s) * s;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn surface_adapt_emit_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let idx = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let side = adapt.side;
    let pid = idx / (side * side);
    if (pid >= adapt.patches_u * adapt.patches_v) { return; }
    let cell_local = idx % (side * side);
    let j = cell_local % side;
    let k = cell_local / side;
    let pd = adapt_patches[pid];
    // A vista refaz só os retalhos marcados (os demais seguem como estão no buffer da vista).
    if (adapt.view != 0u && pd.w == 0u) { return; }
    let l = pd.x & 0xFFu;
    let n = 1u << l;
    if (j > n || k > n) { return; }
    let pi = pid % adapt.patches_u;
    let qi = pid / adapt.patches_u;
    var jj = j;
    var kk = k;
    if (k == 0u) { jj = adapt_snap(jj, l, adapt_neighbor(i32(pi), i32(qi) - 1, l)); }
    if (k == n) { jj = adapt_snap(jj, l, adapt_neighbor(i32(pi), i32(qi) + 1, l)); }
    if (j == 0u) { kk = adapt_snap(kk, l, adapt_neighbor(i32(pi) - 1, i32(qi), l)); }
    if (j == n) { kk = adapt_snap(kk, l, adapt_neighbor(i32(pi) + 1, i32(qi), l)); }
    let uv = adapt_uv(pi, qi, f32(jj) / f32(n), f32(kk) / f32(n));
    let data = surface_fn_params(surface_params.record_slot);
    let vi = pd.y + k * (n + 1u) + j;
    let o = vi;
    // A normal de reserva e o vértice mantido: da fatia do quadro anterior na série (spec 043); nas vistas, que não têm
    // série, do próprio buffer.
    var before = adapt_vertices[o];
    if (adapt.view == 0u) { before = adapt_previous_vertices[o]; }
    let prev = vec3f(before.nx, before.ny, before.nz);
    // O passo da malha no uv que filtra o deslocamento (spec 011): o do nível do retalho; na borda, o do menor nível dos
    // retalhos que a dividem (e no canto, dos quatro) — os dois lados calculam a mesma altura, sem fresta.
    var lw = l;
    if (k == 0u) { lw = min(lw, adapt_neighbor(i32(pi), i32(qi) - 1, l)); }
    if (k == n) { lw = min(lw, adapt_neighbor(i32(pi), i32(qi) + 1, l)); }
    if (j == 0u) { lw = min(lw, adapt_neighbor(i32(pi) - 1, i32(qi), l)); }
    if (j == n) { lw = min(lw, adapt_neighbor(i32(pi) + 1, i32(qi), l)); }
    if ((j == 0u || j == n) && (k == 0u || k == n)) {
        let cp = i32(pi) + select(1, -1, j == 0u);
        let cq = i32(qi) + select(1, -1, k == 0u);
        // O retalho da diagonal só conta quando existe (os dois vizinhos de aresta existem ou dão a volta).
        if (adapt_inside(cp, cq)) { lw = min(lw, adapt_neighbor(cp, cq, l)); }
    }
    let spacing = vec2f(1.0 / f32(adapt.patches_u), 1.0 / f32(adapt.patches_v)) / f32(1u << lw);
    let at = surface_displaced_at(uv.u, uv.v, uv.su, uv.sv, spacing, time.simulated, data, select(prev, vec3f(0.0, 1.0, 0.0), dot(prev, prev) == 0.0));
    if (at.finite) {
        adapt_vertices[o].px = at.position.x;
        adapt_vertices[o].py = at.position.y;
        adapt_vertices[o].pz = at.position.z;
        adapt_vertices[o].nx = at.normal.x;
        adapt_vertices[o].ny = at.normal.y;
        adapt_vertices[o].nz = at.normal.z;
        adapt_vertices[o].u = uv.su;
        adapt_vertices[o].v = uv.sv;
    } else if (adapt.view == 0u) {
        adapt_vertices[o] = before;
    }
    if (adapt.view == 0u) { surface_diff[adapt.diff_first + vi] = adapt_forms(uv, data); }
    if (j < n && k < n) {
        let a = vi;
        let b = a + 1u;
        let c = a + n + 1u;
        let d = c + 1u;
        let cell = k * n + j;
        let ib = pd.z + 6u * cell;
        adapt_indices[ib] = a;
        adapt_indices[ib + 1u] = b;
        adapt_indices[ib + 2u] = c;
        adapt_indices[ib + 3u] = b;
        adapt_indices[ib + 4u] = d;
        adapt_indices[ib + 5u] = c;
        if (adapt.view != 0u) { return; }
        let eb = pd.w + 6u * cell;
        adapt_edges[eb] = a;
        adapt_edges[eb + 1u] = b;
        adapt_edges[eb + 2u] = a;
        adapt_edges[eb + 3u] = c;
        adapt_edges[eb + 4u] = b;
        adapt_edges[eb + 5u] = c;
        let extra = pd.w + 6u * n * n;
        if (k == n - 1u) {
            adapt_edges[extra + 2u * j] = c;
            adapt_edges[extra + 2u * j + 1u] = d;
        }
        if (j == n - 1u) {
            adapt_edges[extra + 2u * n + 2u * k] = b;
            adapt_edges[extra + 2u * n + 2u * k + 1u] = d;
        }
    }
}
