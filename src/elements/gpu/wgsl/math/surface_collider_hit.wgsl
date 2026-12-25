// Consulta de um colisor de superfície (spec 010): campo de alturas (terreno) ou de distâncias com sinal (superfície
// geral) construído na GPU pelo `SurfaceColliderFlow`, uma cópia por passo fixo do quadro quando a superfície anima.
// A cópia lida é a do passo corrente: a primeira cujo tempo (fim do passo) não é anterior a `collider_time`, que o
// kernel hospedeiro define com o tempo da iteração (`field_time` dos parâmetros do solver) antes de consultar.
//
// Layout de cada cópia no pool `collider_surface_field` (floats a partir de `first + k · copy_stride`):
//   0..2 caixa local mínima · 4..6 caixa local máxima · 8..23 inversa da matriz de mundo (colunas)
//   24..35 matriz normal mundo ← local (3 colunas de vec4) · 36 escala local → mundo das distâncias
//   37 cópias construídas (u32) · 40..55 tempos das cópias · 56..58 nós por eixo (u32) · 59 floats por cópia (u32)
//   60 modo (u32: 0 altura, 1 distância) · 61 folga (m) · 62 início da faixa dos triângulos (u32, a partir de `first`)
//   · 63 triângulos (u32; 0: só o campo) — de 37 a 63 só na cópia 0 · 64.. valores (nós da grade; altura: x + nx·z;
//   distância: x + nx·(y + ny·z))
// A faixa dos triângulos (o colisor de malha com o contato pelos triângulos, spec 046, T072), depois das cópias, no
// espaço da malha: os vértices (`x, y, z, 1`, três por triângulo), os nós da árvore de volumes deles (2n − 1, dois
// `vec4u` cada: a caixa e os filhos; a folha aponta o triângulo) e, por triângulo, a normal do vizinho de cada aresta
// (`xyz`; `w` = 1 se há vizinho).
// Altura: nó sem triângulo acima = SURFACE_NO_HEIGHT (fora do terreno: sem contato). Distância: fora da caixa, a distância continuada do ponto mais próximo da caixa.
//
// As consultas recebem o início do colisor no pool (`first`; quem consulta o obtém das suas contagens).
// Requer: o recurso `collider_surface_field`; struct `ColliderHit`.

const SURFACE_COLLIDER_HEADER: u32 = 64u;
const SURFACE_NO_HEIGHT: f32 = -3.0e38;
const SURFACE_FAR: f32 = 3.0e38;

// Tempo da iteração do solver que consulta (definido pelo kernel hospedeiro; 0 escolhe a primeira cópia).
var<private> collider_time: f32;

// Cópia do passo de `collider_time`: a primeira construída cujo tempo não é anterior a ele (tolerância relativa).
fn surface_copy(first: u32, built: u32) -> u32 {
    let tol = 1e-5 * max(1.0, abs(collider_time));
    var k = 0u;
    loop {
        if (k + 1u >= built || surface_field(first, 40u + k) >= collider_time - tol) { break; }
        k++;
    }
    return k;
}

fn surface_field(base: u32, k: u32) -> f32 {
    return collider_surface_field[base + k];
}

fn surface_field3(base: u32, k: u32) -> vec3f {
    return vec3f(surface_field(base, k), surface_field(base, k + 1u), surface_field(base, k + 2u));
}

// Sem contato: distância enorme com a normal para cima.
fn surface_hit_far() -> ColliderHit {
    return ColliderHit(SURFACE_FAR, vec3f(0.0, 1.0, 0.0));
}

// Altura no nó (ix, iz) da cópia.
fn surface_height_at(base: u32, nx: u32, ix: u32, iz: u32) -> f32 {
    return surface_field(base, SURFACE_COLLIDER_HEADER + ix + nx * iz);
}

// Gradiente da altura (∂h/∂x, ∂h/∂z) no nó, por diferenças centrais (de um lado na borda ou junto a nó sem altura).
fn surface_height_gradient(base: u32, c: SurfaceColliderInfo, ix: u32, iz: u32, cell: vec2f) -> vec2f {
    let h = surface_height_at(base, c.nx, ix, iz);
    let x0 = select(ix, ix - 1u, ix > 0u);
    let x1 = min(ix + 1u, c.nx - 1u);
    let z0 = select(iz, iz - 1u, iz > 0u);
    let z1 = min(iz + 1u, c.nz - 1u);
    var hx0 = surface_height_at(base, c.nx, x0, iz);
    var hx1 = surface_height_at(base, c.nx, x1, iz);
    var hz0 = surface_height_at(base, c.nx, ix, z0);
    var hz1 = surface_height_at(base, c.nx, ix, z1);
    var dx = f32(x1 - x0);
    var dz = f32(z1 - z0);
    if (hx0 <= SURFACE_NO_HEIGHT) { hx0 = h; dx = f32(x1 - ix); }
    if (hx1 <= SURFACE_NO_HEIGHT) { hx1 = h; dx = f32(ix - x0); }
    if (hz0 <= SURFACE_NO_HEIGHT) { hz0 = h; dz = f32(z1 - iz); }
    if (hz1 <= SURFACE_NO_HEIGHT) { hz1 = h; dz = f32(iz - z0); }
    return vec2f(
        select(0.0, (hx1 - hx0) / (dx * cell.x), dx > 0.0),
        select(0.0, (hz1 - hz0) / (dz * cell.y), dz > 0.0),
    );
}

// Distância no nó (ix, iy, iz) da cópia.
fn surface_distance_at(base: u32, nx: u32, ny: u32, ix: u32, iy: u32, iz: u32) -> f32 {
    return surface_field(base, SURFACE_COLLIDER_HEADER + ix + nx * (iy + ny * iz));
}

// Metadados do colisor (cópia 0 do campo).
struct SurfaceColliderInfo {
    first: u32,
    nx: u32,
    ny: u32,
    nz: u32,
    copy_stride: u32,
    mode: u32,
    margin: f32,
}

fn surface_collider_info(first: u32) -> SurfaceColliderInfo {
    return SurfaceColliderInfo(
        first,
        bitcast<u32>(surface_field(first, 56u)),
        bitcast<u32>(surface_field(first, 57u)),
        bitcast<u32>(surface_field(first, 58u)),
        bitcast<u32>(surface_field(first, 59u)),
        bitcast<u32>(surface_field(first, 60u)),
        surface_field(first, 61u),
    );
}

// ── A malha por triângulos ────────────────────────────────────────────────────────────────────────────────────────
// Profundidade da pilha da descida e nós visitados por consulta, no máximo.
const SURFACE_MESH_STACK: u32 = 32u;
const SURFACE_MESH_BUDGET: u32 = 512u;
// Até quantas células do campo do ponto a distância é a dos triângulos (longe, a do campo).
const SURFACE_MESH_REACH: f32 = 3.0;

// A faixa dos triângulos de um colisor: as palavras de começo dos vértices, dos nós e das normais vizinhas.
struct SurfaceMesh {
    count: u32,
    vertices: u32,
    nodes: u32,
    neighbors: u32,
}

fn surface_mesh(first: u32) -> SurfaceMesh {
    var m: SurfaceMesh;
    m.count = bitcast<u32>(surface_field(first, 63u));
    m.vertices = first + bitcast<u32>(surface_field(first, 62u));
    m.nodes = m.vertices + 12u * m.count;
    m.neighbors = m.nodes + 8u * max(2u * m.count, 1u) - 8u;
    return m;
}

fn surface_mesh_vertex(m: SurfaceMesh, t: u32, k: u32) -> vec3f {
    return surface_field3(m.vertices, 12u * t + 4u * k);
}

fn surface_mesh_node(m: SurfaceMesh, i: u32) -> RayNode {
    let w = m.nodes + 8u * i;
    return RayNode(
        surface_field3(w, 0u), bitcast<u32>(surface_field(w, 3u)), surface_field3(w, 4u), bitcast<u32>(surface_field(w, 7u)),
    );
}

// O ponto do triângulo `abc` mais próximo de `p` (Ericson, "Real-Time Collision Detection", 5.1.5) e a feição dele:
// `w` = 0 a face, 1 a 3 as arestas (ab, bc, ca), 4 a 6 os vértices (a, b, c).
fn surface_triangle_closest(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> vec4f {
    let ab = b - a;
    let ac = c - a;
    let ap = p - a;
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if (d1 <= 0.0 && d2 <= 0.0) { return vec4f(a, 4.0); }
    let bp = p - b;
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if (d3 >= 0.0 && d4 <= d3) { return vec4f(b, 5.0); }
    let vc = d1 * d4 - d3 * d2;
    if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) { return vec4f(a + ab * (d1 / (d1 - d3)), 1.0); }
    let cp = p - c;
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if (d6 >= 0.0 && d5 <= d6) { return vec4f(c, 6.0); }
    let vb = d5 * d2 - d1 * d6;
    if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) { return vec4f(a + ac * (d2 / (d2 - d6)), 3.0); }
    let va = d3 * d6 - d5 * d4;
    if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) {
        return vec4f(b + (c - b) * ((d4 - d3) / ((d4 - d3) + (d5 - d6))), 2.0);
    }
    let denom = 1.0 / (va + vb + vc);
    return vec4f(a + ab * (vb * denom) + ac * (vc * denom), 0.0);
}

// O triângulo mais próximo de `p` (no espaço da malha) até `reach`, pela árvore: o triângulo (`NONE` sem nenhum), o
// ponto mais próximo e a feição dele.
struct SurfaceMeshHit {
    triangle: u32,
    point: vec3f,
    feature: u32,
}

fn surface_mesh_closest(m: SurfaceMesh, p: vec3f, reach: f32) -> SurfaceMeshHit {
    var out = SurfaceMeshHit(NONE, p, 0u);
    var best = reach * reach;
    var stack: array<u32, SURFACE_MESH_STACK>;
    stack[0] = 0u;
    var top = 1u;
    var budget = SURFACE_MESH_BUDGET;
    while (top > 0u && budget > 0u) {
        budget -= 1u;
        top -= 1u;
        let node = surface_mesh_node(m, stack[top]);
        // A distância do ponto à caixa do nó: o que está mais longe que o melhor não tem triângulo mais perto.
        let gap = max(max(node.lo - p, p - node.hi), vec3f(0.0));
        if (dot(gap, gap) > best) { continue; }
        if ((node.left & RAY_LEAF) != 0u) {
            let t = node.right;
            let q = surface_triangle_closest(
                p, surface_mesh_vertex(m, t, 0u), surface_mesh_vertex(m, t, 1u), surface_mesh_vertex(m, t, 2u),
            );
            let d = dot(p - q.xyz, p - q.xyz);
            if (d < best) {
                best = d;
                out = SurfaceMeshHit(t, q.xyz, u32(q.w));
            }
            continue;
        }
        if (top + 2u > SURFACE_MESH_STACK) { break; }
        stack[top] = node.left;
        stack[top + 1u] = node.right;
        top += 2u;
    }
    return out;
}

// A distância com sinal e a normal (no espaço da malha) do ponto `p` pelo triângulo mais próximo. Na face, a distância
// ao plano dela e a normal dela (exatas: a direção do ponto mais próximo seria o arredondamento dele). Na aresta e no
// vértice, a direção do ponto mais próximo, com o sinal pela soma das normais da face e da vizinha (a pseudonormal; sem
// vizinha, a da face) ou, no vértice, pelo do campo (`field_sign`); colado nelas (a distância no arredondamento), a
// normal da face. Sem triângulo ao alcance, `dist` = SURFACE_FAR.
fn surface_mesh_hit(m: SurfaceMesh, p: vec3f, reach: f32, field_sign: f32) -> ColliderHit {
    let hit = surface_mesh_closest(m, p, reach);
    if (hit.triangle == NONE) { return surface_hit_far(); }
    let a = surface_mesh_vertex(m, hit.triangle, 0u);
    let e1 = surface_mesh_vertex(m, hit.triangle, 1u) - a;
    let e2 = surface_mesh_vertex(m, hit.triangle, 2u) - a;
    let face = normalize(cross(e1, e2));
    if (hit.feature == 0u) { return ColliderHit(dot(p - a, face), face); }
    var side = face;
    if (hit.feature <= 3u) {
        let at = 12u * hit.triangle + 4u * (hit.feature - 1u);
        if (surface_field(m.neighbors, at + 3u) > 0.5) { side = face + surface_field3(m.neighbors, at); }
    }
    let v = p - hit.point;
    let d = length(v);
    var sign = select(-1.0, 1.0, dot(v, side) >= 0.0);
    if (hit.feature >= 4u) { sign = select(-1.0, 1.0, field_sign >= 0.0); }
    // O arredondamento do ponto mais próximo: ~1e-6 da medida do triângulo.
    if (d <= 1e-6 * max(length(e1), length(e2))) { return ColliderHit(sign * d, normalize(side)); }
    return ColliderHit(sign * d, sign * v / d);
}

// A matriz de mundo da malha (local → mundo absoluto): a inversa afim da inversa do cabeçalho (cópia 0: a malha tem
// uma cópia só).
fn surface_mesh_world(first: u32) -> mat4x4f {
    return affine_inverse(mat4x4f(
        vec4f(surface_field3(first, 8u), 0.0), vec4f(surface_field3(first, 12u), 0.0),
        vec4f(surface_field3(first, 16u), 0.0), vec4f(surface_field3(first, 20u), 1.0),
    ));
}

// Os triângulos (até `SURFACE_MESH_PICK`) cuja caixa toca a caixa `[lo, hi]` (no espaço da malha), pela árvore.
const SURFACE_MESH_PICK: u32 = 16u;
struct SurfaceMeshPick {
    count: u32,
    triangles: array<u32, SURFACE_MESH_PICK>,
}

fn surface_mesh_pick(m: SurfaceMesh, lo: vec3f, hi: vec3f) -> SurfaceMeshPick {
    var out: SurfaceMeshPick;
    out.count = 0u;
    var stack: array<u32, SURFACE_MESH_STACK>;
    stack[0] = 0u;
    var top = 1u;
    var budget = SURFACE_MESH_BUDGET;
    while (top > 0u && budget > 0u && out.count < SURFACE_MESH_PICK) {
        budget -= 1u;
        top -= 1u;
        let node = surface_mesh_node(m, stack[top]);
        if (any(node.lo > hi) || any(node.hi < lo)) { continue; }
        if ((node.left & RAY_LEAF) != 0u) {
            out.triangles[out.count] = node.right;
            out.count += 1u;
            continue;
        }
        if (top + 2u > SURFACE_MESH_STACK) { break; }
        stack[top] = node.left;
        stack[top + 1u] = node.right;
        top += 2u;
    }
    return out;
}

// A normal vizinha da aresta `k` do triângulo `t` (`w` = 1 se há vizinho).
fn surface_mesh_neighbor(m: SurfaceMesh, t: u32, k: u32) -> vec4f {
    let at = 12u * t + 4u * k;
    return vec4f(surface_field3(m.neighbors, at), surface_field(m.neighbors, at + 3u));
}

// A normal `n` (da malha para fora, no espaço da malha) dentro do cone das normais de uma feição da malha: as faces
// `face` e as vizinhas `a` e `b` (`w` = 0: sem vizinha; na aresta, `b` = `a`). Uma feição plana (a vizinha igual à face)
// só tem a normal da face — o vértice e a aresta internos de uma malha plana não empurram de lado; numa quina, a
// normal fica entre as das faces que se encontram nela. Devolve a normal levada para o cone (a mais próxima dele).
fn surface_mesh_cone(n: vec3f, face: vec3f, a: vec4f, b: vec4f) -> vec3f {
    var best = face;
    var inside = dot(n, face) >= 0.0;
    for (var k = 0u; k < 2u; k++) {
        let side = select(a, b, k == 1u);
        if (side.w < 0.5) { continue; }
        // A normal está no cone (no plano das duas normais) entre a face e a vizinha se não passa de nenhuma delas.
        let lim = dot(face, side.xyz);
        if (dot(n, face) < lim - 1e-4 || dot(n, side.xyz) < lim - 1e-4) { inside = false; }
        if (dot(side.xyz, n) > dot(best, n)) { best = side.xyz; }
    }
    if (inside) { return n; }
    return best;
}

// ── Os níveis de altura (spec 050) ────────────────────────────────────────────────────────────────────────────────
// Modo 2: `ny` níveis de `nx` × `nx` alturas em volta de um centro, o nível l com a célula dobrada l vezes — os dados de
// um campo em grade de vários níveis, gravados pelo grafo de geometria que desenha o terreno. Depois do cabeçalho vêm a
// grade de cada nível (canto x, canto z, lado da célula, —) e as alturas (nível, linha, coluna). A altura num ponto é
// a do nível mais fino que o contém, pelo triângulo da célula (os mesmos dois da malha desenhada, `set.cellsMesh`), e na
// faixa de `(nx − 1)/8` células junto à borda dele os nós vão para os do nível seguinte, como na malha.

// A grade do nível `level`: (canto x, canto z, lado da célula).
fn surface_level_grid(c: SurfaceColliderInfo, base: u32, level: u32) -> vec3f {
    return surface_field3(base, SURFACE_COLLIDER_HEADER + 4u * level);
}

// A altura no nó (x, z) do nível `level` (fora da grade, o da borda).
fn surface_level_at(c: SurfaceColliderInfo, base: u32, level: u32, g: vec2i) -> f32 {
    let q = vec2u(clamp(g, vec2i(0), vec2i(i32(c.nx) - 1)));
    return surface_field(base, SURFACE_COLLIDER_HEADER + 4u * c.ny + level * c.nx * c.nx + q.y * c.nx + q.x);
}

// A altura e a inclinação (dh/dx, dh/dz) no nó `n` do nível `level` (diferenças centrais).
fn surface_level_node(c: SurfaceColliderInfo, base: u32, level: u32, n: vec2i) -> vec3f {
    let cell = surface_level_grid(c, base, level).z;
    return vec3f(
        surface_level_at(c, base, level, n),
        (surface_level_at(c, base, level, n + vec2i(1, 0)) - surface_level_at(c, base, level, n - vec2i(1, 0))) / (2.0 * cell),
        (surface_level_at(c, base, level, n + vec2i(0, 1)) - surface_level_at(c, base, level, n - vec2i(0, 1))) / (2.0 * cell),
    );
}

// Quanto o nó `n` do nível `level` já é do nível seguinte (0 a 1): cresce na faixa junto à borda de fora, como na
// malha desenhada (`set.cellsMesh`); 0 no último nível.
fn surface_level_alpha(c: SurfaceColliderInfo, level: u32, n: vec2i) -> f32 {
    if (level + 1u >= c.ny) { return 0.0; }
    let cells = i32(c.nx) - 1;
    let edge = min(min(n.x, cells - n.x), min(n.y, cells - n.y));
    return clamp(1.0 - f32(edge) / f32(cells / 8), 0.0, 1.0);
}

// O nó `n` do nível `level` como a malha desenhada o tem: onde ele fica (em células do nível) e a altura com a
// inclinação. Na faixa de transição o nó de coluna ou linha ímpar desliza para o vizinho par, e a altura e a inclinação
// vão para as do nível seguinte nesse ponto.
struct SurfaceLevelVertex {
    at: vec2f,
    value: vec3f,
}

fn surface_level_vertex(c: SurfaceColliderInfo, base: u32, level: u32, n: vec2i) -> SurfaceLevelVertex {
    let own = surface_level_node(c, base, level, n);
    let alpha = surface_level_alpha(c, level, n);
    if (alpha <= 0.0) { return SurfaceLevelVertex(vec2f(n), own); }
    let grid = surface_level_grid(c, base, level);
    let next = surface_level_grid(c, base, level + 1u);
    let even = n - (n & vec2i(1));
    let at = vec2i(round((grid.xy + vec2f(even) * grid.z - next.xy) / next.z));
    return SurfaceLevelVertex(
        mix(vec2f(n), vec2f(even), alpha),
        mix(own, surface_level_node(c, base, level + 1u, at), alpha),
    );
}

// O valor (altura e inclinação) do triângulo (a, b, d) no ponto `g`, se `g` está nele: `w` = 1; fora, ou no triângulo
// nulo, `w` = 0.
fn surface_level_triangle(g: vec2f, a: SurfaceLevelVertex, b: SurfaceLevelVertex, d: SurfaceLevelVertex) -> vec4f {
    let e1 = b.at - a.at;
    let e2 = d.at - a.at;
    let det = e1.x * e2.y - e1.y * e2.x;
    if (abs(det) < 1e-9) { return vec4f(0.0); }
    let q = g - a.at;
    let u = (q.x * e2.y - q.y * e2.x) / det;
    let v = (e1.x * q.y - e1.y * q.x) / det;
    if (u < -1e-4 || v < -1e-4 || u + v > 1.0 + 1e-4) { return vec4f(0.0); }
    return vec4f(a.value + (b.value - a.value) * u + (d.value - a.value) * v, 1.0);
}

// A célula `i` do nível no ponto `g`: os dois triângulos dela, como na malha — (a, c, b) e (b, c, e), com a diagonal
// de b a c.
fn surface_level_cell(c: SurfaceColliderInfo, base: u32, level: u32, i: vec2i, g: vec2f) -> vec4f {
    let vb = surface_level_vertex(c, base, level, i + vec2i(1, 0));
    let vc = surface_level_vertex(c, base, level, i + vec2i(0, 1));
    let low = surface_level_triangle(g, surface_level_vertex(c, base, level, i), vb, vc);
    if (low.w > 0.0) { return low; }
    return surface_level_triangle(g, surface_level_vertex(c, base, level, i + vec2i(1, 1)), vc, vb);
}

fn surface_levels_hit(c: SurfaceColliderInfo, base: u32, local: vec3f) -> ColliderHit {
    let cells = f32(c.nx - 1u);
    for (var level = 0u; level < c.ny; level++) {
        let grid = surface_level_grid(c, base, level);
        let g = (local.xz - grid.xy) / grid.z;
        if (!(g.x >= 0.0 && g.y >= 0.0 && g.x <= cells && g.y <= cells)) { continue; }
        let i = vec2i(min(vec2u(g), vec2u(c.nx - 2u)));
        var value = surface_level_cell(c, base, level, i, g);
        // Na faixa de transição os nós deslizam até uma célula para o lado menor: o ponto pode estar no triângulo de
        // uma célula vizinha do lado maior.
        if (value.w == 0.0) { value = surface_level_cell(c, base, level, i + vec2i(1, 0), g); }
        if (value.w == 0.0) { value = surface_level_cell(c, base, level, i + vec2i(0, 1), g); }
        if (value.w == 0.0) { value = surface_level_cell(c, base, level, i + vec2i(1, 1), g); }
        if (value.w == 0.0) { continue; }
        // A distância pela altura do triângulo; a normal pela inclinação dos nós interpolada (contínua nas arestas).
        let normal = normalize(vec3f(-value.y, 1.0, -value.z));
        return ColliderHit((local.y - value.x) * normal.y, normal);
    }
    // Fora do último nível: sem terreno.
    return surface_hit_far();
}

// Folga de contato do colisor que começa em `first` (somada ao raio de quem colide).
fn surface_collider_margin(first: u32) -> f32 {
    return surface_field(first, 61u);
}

fn collider_hit_surface(first: u32, p: vec3f) -> ColliderHit {
    let c = surface_collider_info(first);
    let built = bitcast<u32>(surface_field(c.first, 37u));
    if (built == 0u || c.nx < 2u || c.nz < 2u) { return surface_hit_far(); }
    let k = surface_copy(c.first, built);
    let base = c.first + k * c.copy_stride;
    let inv = mat4x4f(
        vec4f(surface_field3(base, 8u), surface_field(base, 11u)),
        vec4f(surface_field3(base, 12u), surface_field(base, 15u)),
        vec4f(surface_field3(base, 16u), surface_field(base, 19u)),
        vec4f(surface_field3(base, 20u), surface_field(base, 23u)),
    );
    let normal_m = mat3x3f(surface_field3(base, 24u), surface_field3(base, 28u), surface_field3(base, 32u));
    let scale = surface_field(base, 36u);
    let h = surface_hit_local(c, base, (inv * vec4f(p, 1.0)).xyz);
    if (h.dist >= SURFACE_FAR) { return h; }
    let nw = normal_m * h.normal;
    let lw = length(nw);
    return ColliderHit(h.dist * scale, select(vec3f(0.0, 1.0, 0.0), nw / lw, lw > 1e-12));
}

// O colisor de superfície `first` no ponto `local` do espaço dele (o da entidade), com a distância e a normal nele: a
// consulta do corpo de malha (spec 046, T076), que leva o ponto ao espaço da malha pela pose do corpo no passo — a
// transformação do cabeçalho é a do quadro anterior. Uma cópia só (a malha não anima por dentro).
fn collider_hit_surface_local(first: u32, local: vec3f) -> ColliderHit {
    let c = surface_collider_info(first);
    if (bitcast<u32>(surface_field(c.first, 37u)) == 0u || c.nx < 2u || c.nz < 2u) { return surface_hit_far(); }
    return surface_hit_local(c, c.first, local);
}

// A distância e a normal no espaço do colisor (a cópia em `base`): o campo de alturas, ou o de distâncias com a
// distância exata dos triângulos perto da malha que os tem.
fn surface_hit_local(c: SurfaceColliderInfo, base: u32, local: vec3f) -> ColliderHit {
    if (c.mode == 2u) { return surface_levels_hit(c, base, local); }
    let lo = surface_field3(base, 0u);
    let hi = surface_field3(base, 4u);
    let extent = max(hi - lo, vec3f(1e-12));
    var dl: f32;
    var nl: vec3f;
    if (c.mode == 0u) {
        let gx = (local.x - lo.x) / extent.x * f32(c.nx - 1u);
        let gz = (local.z - lo.z) / extent.z * f32(c.nz - 1u);
        if (!(gx >= 0.0 && gz >= 0.0 && gx <= f32(c.nx - 1u) && gz <= f32(c.nz - 1u))) { return surface_hit_far(); }
        let ix = min(u32(gx), c.nx - 2u);
        let iz = min(u32(gz), c.nz - 2u);
        let fx = gx - f32(ix);
        let fz = gz - f32(iz);
        let h00 = surface_height_at(base, c.nx, ix, iz);
        let h10 = surface_height_at(base, c.nx, ix + 1u, iz);
        let h01 = surface_height_at(base, c.nx, ix, iz + 1u);
        let h11 = surface_height_at(base, c.nx, ix + 1u, iz + 1u);
        if (min(min(h00, h10), min(h01, h11)) <= SURFACE_NO_HEIGHT) { return surface_hit_far(); }
        let h = mix(mix(h00, h10, fx), mix(h01, h11, fx), fz);
        // Normal contínua: gradiente nos nós por diferenças centrais (de um lado na borda), interpolado.
        let cell = vec2f(extent.x / f32(c.nx - 1u), extent.z / f32(c.nz - 1u));
        let g = mix(
            mix(surface_height_gradient(base, c, ix, iz, cell), surface_height_gradient(base, c, ix + 1u, iz, cell), fx),
            mix(surface_height_gradient(base, c, ix, iz + 1u, cell), surface_height_gradient(base, c, ix + 1u, iz + 1u, cell), fx),
            fz,
        );
        nl = normalize(vec3f(-g.x, 1.0, -g.y));
        dl = (local.y - h) * nl.y;
    } else {
        let n = vec3f(f32(c.nx - 1u), f32(c.ny - 1u), f32(c.nz - 1u));
        let g_raw = (local - lo) / extent * n;
        if (!(all(g_raw == g_raw))) { return surface_hit_far(); }
        // Fora da caixa do campo, a consulta é no ponto mais próximo da caixa (abaixo: a distância continuada).
        let g = clamp(g_raw, vec3f(0.0), n);
        let ix = min(u32(g.x), c.nx - 2u);
        let iy = min(u32(g.y), c.ny - 2u);
        let iz = min(u32(g.z), c.nz - 2u);
        let f = g - vec3f(f32(ix), f32(iy), f32(iz));
        let d000 = surface_distance_at(base, c.nx, c.ny, ix, iy, iz);
        let d100 = surface_distance_at(base, c.nx, c.ny, ix + 1u, iy, iz);
        let d010 = surface_distance_at(base, c.nx, c.ny, ix, iy + 1u, iz);
        let d110 = surface_distance_at(base, c.nx, c.ny, ix + 1u, iy + 1u, iz);
        let d001 = surface_distance_at(base, c.nx, c.ny, ix, iy, iz + 1u);
        let d101 = surface_distance_at(base, c.nx, c.ny, ix + 1u, iy, iz + 1u);
        let d011 = surface_distance_at(base, c.nx, c.ny, ix, iy + 1u, iz + 1u);
        let d111 = surface_distance_at(base, c.nx, c.ny, ix + 1u, iy + 1u, iz + 1u);
        let x00 = mix(d000, d100, f.x);
        let x10 = mix(d010, d110, f.x);
        let x01 = mix(d001, d101, f.x);
        let x11 = mix(d011, d111, f.x);
        let y0 = mix(x00, x10, f.y);
        let y1 = mix(x01, x11, f.y);
        dl = mix(y0, y1, f.z);
        // Gradiente da interpolação trilinear (por célula), em unidades locais.
        let cell = extent / n;
        let gx = mix(mix(d100 - d000, d110 - d010, f.y), mix(d101 - d001, d111 - d011, f.y), f.z) / cell.x;
        let gy = mix(x10 - x00, x11 - x01, f.z) / cell.y;
        let gz = (y1 - y0) / cell.z;
        let grad = vec3f(gx, gy, gz);
        let len = length(grad);
        nl = select(vec3f(0.0, 1.0, 0.0), grad / len, len > 1e-12);
        let off = (g_raw - g) * cell;
        // Perto da malha com o contato pelos triângulos: a distância exata ao triângulo mais próximo.
        let mesh = surface_mesh(c.first);
        let near = SURFACE_MESH_REACH * max(max(cell.x, cell.y), cell.z);
        if (mesh.count > 0u && abs(dl) + length(off) < near) {
            let exact = surface_mesh_hit(mesh, local, near + max(max(cell.x, cell.y), cell.z), dl);
            if (exact.dist < SURFACE_FAR) { return exact; }
        }
        if (any(off != vec3f(0.0))) {
            // Fora da caixa: a distância até o ponto da superfície mais próximo do ponto da caixa — um corpo maior que a
            // folga do campo toca a superfície na hora, e não só quando o centro entra na caixa. Vale com o ponto da
            // caixa do lado de fora; do lado de dentro (ao lado de uma superfície aberta), sem contato.
            if (dl < 0.0) { return surface_hit_far(); }
            let v = off + nl * dl;
            dl = length(v);
            nl = select(nl, v / dl, dl > 1e-12);
        }
    }
    return ColliderHit(dl, nl);
}
