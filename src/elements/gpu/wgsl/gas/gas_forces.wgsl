// As forças do gás (spec 047, T058; Fedkiw, Stam e Jensen 2001): o empuxo — o gás quente sobe e o carregado de fumaça
// desce — e o confinamento de vórtices, que devolve aos redemoinhos a energia que a advecção dissipa. Três passes sobre
// o trabalho do passo (`gas_work`, 4 valores por voxel): a vorticidade no centro de cada voxel e o módulo dela
// (`gas_curl_main`); a força do confinamento no centro, ε · lado · (N × ω) com N na direção em que o módulo cresce
// (`gas_confine_main`, que lê só o módulo dos vizinhos); e a soma das forças na velocidade de cada face
// (`gas_forces_main`: a média dos dois voxels que a face separa). O passe da vorticidade também assenta no voxel a
// fumaça e o calor que a advecção trouxe para a frente (as palavras 1 e 2 do trabalho, em ponto fixo — ver
// `gas_advect.wgsl`), antes de gravar a vorticidade por cima.
// Requer: WORKGROUP_SIZE, NONE, gas, gas_common, gas_grid, gas_state, gas_work.

/** A velocidade da face `c` do voxel de índice `i` (zero sem bloco). */
fn gas_face(i: u32, c: u32) -> f32 {
    if (i == NONE) { return 0.0; }
    return gas_state[i * GAS_WORDS + c];
}

/** A componente `c` da velocidade no centro do voxel `v` visto do bloco `brick`: a média das duas faces dela. */
fn gas_center(brick: u32, v: vec3i, c: u32) -> f32 {
    var e = vec3i(0);
    e[c] = 1;
    return 0.5 * (gas_face(gas_near(brick, v), c) + gas_face(gas_near(brick, v + e), c));
}

/** A derivada central da componente `c` da velocidade no eixo `axis`, no centro do voxel `v` (por voxel). */
fn gas_slope(brick: u32, v: vec3i, c: u32, axis: u32) -> f32 {
    var e = vec3i(0);
    e[axis] = 1;
    return 0.5 * (gas_center(brick, v + e, c) - gas_center(brick, v - e, c));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_curl_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    let curl = vec3f(
        gas_slope(at.brick, at.voxel, 2u, 1u) - gas_slope(at.brick, at.voxel, 1u, 2u),
        gas_slope(at.brick, at.voxel, 0u, 2u) - gas_slope(at.brick, at.voxel, 2u, 0u),
        gas_slope(at.brick, at.voxel, 1u, 0u) - gas_slope(at.brick, at.voxel, 0u, 1u),
    ) / gas_voxel();
    let out = at.index * 4u;
    // O que a advecção trouxe para a frente (somas inteiras, lidas pelos bits): entra na fumaça e no calor do voxel.
    let brought = vec2f(
        f32(bitcast<u32>(gas_work[out + 1u])) / GAS_SOURCE_DENSITY,
        f32(bitcast<i32>(gas_work[out + 2u])) / GAS_SOURCE_HEAT,
    );
    if (any(brought != vec2f(0.0))) {
        gas_state[at.index * GAS_WORDS + GAS_DENSITY] += brought.x;
        gas_state[at.index * GAS_WORDS + GAS_HEAT] += brought.y;
    }
    gas_work[out] = curl.x;
    gas_work[out + 1u] = curl.y;
    gas_work[out + 2u] = curl.z;
    gas_work[out + 3u] = length(curl);
}

/** O módulo da vorticidade do voxel de índice `i` (zero sem bloco). */
fn gas_swirl(i: u32) -> f32 {
    if (i == NONE) { return 0.0; }
    return gas_work[i * 4u + 3u];
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_confine_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    let out = at.index * 4u;
    let curl = vec3f(gas_work[out], gas_work[out + 1u], gas_work[out + 2u]);
    var toward = vec3f(0.0);
    for (var c = 0u; c < 3u; c++) {
        var e = vec3i(0);
        e[c] = 1;
        toward[c] = gas_swirl(gas_near(at.brick, at.voxel + e)) - gas_swirl(gas_near(at.brick, at.voxel - e));
    }
    var force = vec3f(0.0);
    let steep = length(toward);
    if (steep > 1.0e-6) { force = gas.fall.w * gas_voxel() * cross(toward / steep, curl); }
    gas_work[out] = force.x;
    gas_work[out + 1u] = force.y;
    gas_work[out + 2u] = force.z;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_forces_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    let here = at.index;
    let density = gas_state[here * GAS_WORDS + GAS_DENSITY];
    let heat = gas_state[here * GAS_WORDS + GAS_HEAT];
    for (var c = 0u; c < 3u; c++) {
        var e = vec3i(0);
        e[c] = 1;
        let back = gas_near(at.brick, at.voxel - e);
        // A face separa este voxel do de trás: a média dos dois (o de trás sem bloco é ar parado e limpo).
        var swirl = gas_work[here * 4u + c];
        var smoke = density;
        var warmth = heat;
        if (back != NONE) {
            swirl += gas_work[back * 4u + c];
            smoke += gas_state[back * GAS_WORDS + GAS_DENSITY];
            warmth += gas_state[back * GAS_WORDS + GAS_HEAT];
        }
        let a = 0.5 * (swirl + gas.lift[c] * warmth + gas.fall[c] * smoke);
        gas_state[here * GAS_WORDS + c] += gas_dt() * a;
    }
}
