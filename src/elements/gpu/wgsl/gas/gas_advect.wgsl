// A advecção do gás (spec 047, T058): semi-lagrangiana (Stam 1999) com o ponto de partida pelo ponto médio (Runge–Kutta
// de 2ª ordem). A velocidade de cada face do voxel é a da fatia anterior no ponto de onde o gás veio; fora dos blocos
// dela, zero (ar parado). A fumaça e o calor são transportados conservando o total (Lentine, Grétarsson e Fedkiw 2011):
// o voxel recolhe dos oito voxels em volta do ponto de partida com os pesos trilineares, mas cada voxel de origem só
// entrega o que tem — os pesos que ele deu somados (`gas_weigh_main`) dividem a entrega quando passam de 1
// (`gas_advect_main`), e o que sobra quando ficam abaixo de 1 é levado para a frente, para os voxels em volta do ponto
// de chegada (`gas_carry_main`; a soma entra no voxel no passe seguinte, o da vorticidade). A soma do que sai de cada
// voxel é exatamente o que ele tinha: o total só muda pelo que entra das fontes e pelo que sai da caixa — com qualquer
// passo de tempo. As somas (ponto fixo, atômicas) ficam no trabalho do passo (`gas_carry`, a vista inteira dele): a
// palavra 0 do voxel de origem (os índices da fatia anterior) guarda os pesos, e as palavras 1 e 2 do voxel do passo, a
// fumaça e o calor trazidos para a frente; `gas_carry_clear_main` as zera.
// No mesmo passe da advecção: a pressão do voxel vem do mesmo voxel da fatia anterior (o ponto de partida das
// iterações); o que as partículas depositaram no voxel (`gas_sources`: as somas em ponto fixo, zeradas aqui) entra na
// fumaça e no calor; e os dois perdem a parte do passo (a dissipação e o resfriamento). Fora da caixa do volume não
// fica fumaça nem calor (o gás sai).
// Requer: WORKGROUP_SIZE, NONE, gas, gas_common, gas_grid, as tabelas `_gas` e `_gas_prev` (leitura), gas_state_prev
// (leitura), gas_state, gas_sources, gas_carry.

/** A unidade dos pesos somados (ponto fixo). */
const GAS_WEIGHT_ONE: f32 = 65536.0;

// O bloco do passo da invocação e o primeiro voxel dele: as leituras a até um bloco de distância chegam aos blocos
// vizinhos (os do passo e os da fatia anterior) pela vizinhança (`gas_links`), sem buscar na tabela.
var<private> gas_home: u32;
var<private> gas_home_cell: vec3i;

/** O lugar do bloco do voxel global `cell` na vizinhança do bloco da invocação, ou `NONE` se está a mais de um bloco. */
fn gas_home_link(cell: vec3i) -> u32 {
    let d = (cell - gas_home_cell) >> vec3u(3u);
    if (gas_home == NONE || any(d < vec3i(-1)) || any(d > vec3i(1))) { return NONE; }
    return gas_home * GAS_LINKS + u32((d.x + 1) + 3 * ((d.y + 1) + 3 * (d.z + 1)));
}

/** O índice do voxel global `cell` na fatia anterior, ou `NONE`. */
fn gas_voxel_before(cell: vec3i) -> u32 {
    let link = gas_home_link(cell);
    var brick = NONE;
    if (link != NONE) {
        brick = gas_links[link + 27u];
    } else {
        brick = brick_find_gas_prev(cell >> vec3u(3u));
    }
    if (brick == NONE) { return NONE; }
    return brick_interior_at(brick, cell & vec3i(7));
}

/** O índice do voxel global `cell` no passo, ou `NONE`. */
fn gas_voxel_now(cell: vec3i) -> u32 {
    let link = gas_home_link(cell);
    var brick = NONE;
    if (link != NONE) {
        brick = gas_links[link];
    } else {
        brick = brick_find_gas(cell >> vec3u(3u));
    }
    if (brick == NONE) { return NONE; }
    return brick_interior_at(brick, cell & vec3i(7));
}

/** O canto `k` (0..7) da célula da rede que contém `q`: o voxel e o peso trilinear dele. */
struct GasCorner {
    cell: vec3i,
    weight: f32,
}

fn gas_corner(q: vec3f, k: u32) -> GasCorner {
    let base = vec3i(floor(q));
    let f = q - vec3f(base);
    let o = vec3i(i32(k & 1u), i32((k >> 1u) & 1u), i32(k >> 2u));
    let w = mix(vec3f(1.0) - f, f, vec3f(o));
    return GasCorner(base + o, w.x * w.y * w.z);
}

/** A palavra `c` da fatia anterior interpolada no ponto `q` da rede (o valor do voxel n fica em q = n). */
fn gas_before(q: vec3f, c: u32) -> f32 {
    var sum = 0.0;
    for (var k = 0u; k < 8u; k++) {
        let corner = gas_corner(q, k);
        let origin = gas_voxel_before(corner.cell);
        if (origin != NONE) { sum += corner.weight * gas_state_prev[origin * GAS_WORDS + c]; }
    }
    return sum;
}

/** A velocidade (m/s) da fatia anterior no ponto `g` (voxels): cada componente interpolada na face dela. */
fn gas_velocity_before(g: vec3f) -> vec3f {
    return vec3f(
        gas_before(g - vec3f(0.0, 0.5, 0.5), 0u),
        gas_before(g - vec3f(0.5, 0.0, 0.5), 1u),
        gas_before(g - vec3f(0.5, 0.5, 0.0), 2u),
    );
}

/** De onde veio (`sign` = 1) ou aonde vai (−1) o que está em `g` (voxels): a velocidade no ponto médio do trajeto. */
fn gas_trace(g: vec3f, sign: f32) -> vec3f {
    let step = sign * gas_dt() / gas_voxel();
    return g - step * gas_velocity_before(g - 0.5 * step * gas_velocity_before(g));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_carry_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let bricks = max(gas_table[GAS_COUNT_WORD], gas_table_prev[GAS_COUNT_WORD]);
    if (i / BRICK_VOXELS >= min(bricks, gas.size.w)) { return; }
    for (var c = 0u; c < 3u; c++) { atomicStore(&gas_carry[i * 4u + c], 0u); }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_weigh_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    let cell = gas_cell_of(at.brick, at.voxel);
    if (!gas_inside(cell)) { return; }
    gas_home = at.brick;
    gas_home_cell = cell - at.voxel;
    let q = gas_trace(vec3f(cell) + vec3f(0.5), 1.0) - vec3f(0.5);
    for (var k = 0u; k < 8u; k++) {
        let corner = gas_corner(q, k);
        let origin = gas_voxel_before(corner.cell);
        if (origin != NONE) { atomicAdd(&gas_carry[origin * 4u], u32(corner.weight * GAS_WEIGHT_ONE + 0.5)); }
    }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_advect_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    let cell = gas_cell_of(at.brick, at.voxel);
    gas_home = at.brick;
    gas_home_cell = cell - at.voxel;
    let out = at.index * GAS_WORDS;
    for (var c = 0u; c < 3u; c++) {
        var face = vec3f(cell) + vec3f(0.5);
        face[c] -= 0.5;
        var q = gas_trace(face, 1.0) - vec3f(0.5);
        q[c] += 0.5;
        gas_state[out + c] = gas_before(q, c);
    }
    var scalars = vec2f(0.0);
    if (gas_inside(cell)) {
        let q = gas_trace(vec3f(cell) + vec3f(0.5), 1.0) - vec3f(0.5);
        for (var k = 0u; k < 8u; k++) {
            let corner = gas_corner(q, k);
            let origin = gas_voxel_before(corner.cell);
            if (origin == NONE) { continue; }
            // O voxel de origem que deu mais do que tem divide a entrega entre os que pediram.
            let given = f32(atomicLoad(&gas_carry[origin * 4u])) / GAS_WEIGHT_ONE;
            scalars += corner.weight / max(given, 1.0) * vec2f(
                gas_state_prev[origin * GAS_WORDS + GAS_DENSITY],
                gas_state_prev[origin * GAS_WORDS + GAS_HEAT],
            );
        }
    }
    // O bloco das mesmas coordenadas na fatia anterior (o do meio da vizinhança).
    let before = gas_links[at.brick * GAS_LINKS + 40u];
    var pressure = 0.0;
    if (before != NONE) {
        let origin = brick_interior_at(before, at.voxel);
        pressure = gas_state_prev[origin * GAS_WORDS + GAS_PRESSURE];
        let smoke = f32(atomicExchange(&gas_sources[origin * 2u], 0u)) / GAS_SOURCE_DENSITY;
        let warmth = f32(bitcast<i32>(atomicExchange(&gas_sources[origin * 2u + 1u], 0u))) / GAS_SOURCE_HEAT;
        if (gas_inside(cell)) { scalars += vec2f(smoke, warmth); }
    }
    scalars *= exp(-gas.rates.xy * gas_dt());
    gas_state[out + GAS_DENSITY] = scalars.x;
    gas_state[out + GAS_HEAT] = scalars.y;
    gas_state[out + GAS_PRESSURE] = pressure;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_carry_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let brick = i / BRICK_VOXELS;
    if (brick >= min(gas_table_prev[GAS_COUNT_WORD], gas.size.w)) { return; }
    let given = f32(atomicLoad(&gas_carry[i * 4u])) / GAS_WEIGHT_ONE;
    if (given >= 1.0) { return; }
    let left = (1.0 - given) * vec2f(gas_state_prev[i * GAS_WORDS + GAS_DENSITY], gas_state_prev[i * GAS_WORDS + GAS_HEAT]);
    if (all(left == vec2f(0.0))) { return; }
    let b = brick_at_gas_prev(brick).xyz;
    let cell = b * BRICK_SIDE + gas_voxel_at(i % BRICK_VOXELS);
    // O bloco das mesmas coordenadas no passo, se há (o de sem conteúdo e longe de quem tem saiu da tabela).
    gas_home = brick_find_gas(b);
    gas_home_cell = b * BRICK_SIDE;
    let q = gas_trace(vec3f(cell) + vec3f(0.5), -1.0) - vec3f(0.5);
    for (var k = 0u; k < 8u; k++) {
        let corner = gas_corner(q, k);
        // Fora da caixa ou dos blocos do passo, o que chega sai do volume.
        if (!gas_inside(corner.cell)) { continue; }
        let target_voxel = gas_voxel_now(corner.cell);
        if (target_voxel == NONE) { continue; }
        let part = corner.weight * left;
        atomicAdd(&gas_carry[target_voxel * 4u + 1u], u32(max(part.x, 0.0) * GAS_SOURCE_DENSITY + 0.5));
        atomicAdd(&gas_carry[target_voxel * 4u + 2u], bitcast<u32>(i32(round(part.y * GAS_SOURCE_HEAT))));
    }
}
