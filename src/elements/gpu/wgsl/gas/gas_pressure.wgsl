// A projeção do gás (spec 047, T058): a pressão que tira a divergência da velocidade (Chorin 1968; a grade escalonada
// de Harlow e Welch 1965 — a divergência de um voxel é a soma das diferenças das faces dele, e o gradiente da pressão
// entre dois voxels cai exatamente na face que os separa). No trabalho do passo (`gas_work`): x a divergência (em
// velocidade: sem dividir pelo lado), y a pressão (em velocidade: vezes o tempo sobre a densidade e o lado), w a marca
// da célula. `gas_divergence_main` calcula a divergência e parte da pressão do passo anterior; as iterações são
// Gauss–Seidel em duas cores com sobrerrelaxação (`gas_relax_red_main` e `gas_relax_black_main`: cada cor lê só a
// outra), em número fixo declarado pelo volume; `gas_project_main` tira o gradiente das faces e guarda a pressão.
// Nas fronteiras: a célula sólida não entra (a face dela tem a velocidade do colisor); fora da caixa e onde não há
// bloco atrás, a pressão é zero (ar livre); onde não há bloco na frente, a face de lá não existe e vale a daqui (o
// eixo não entra na conta) — a tabela guarda um bloco de folga em volta da fumaça, e isso fica longe dela.
// Requer: WORKGROUP_SIZE, NONE, gas, gas_common, gas_grid, gas_state, gas_work.

/** A marca da célula de índice `i`. */
fn gas_mark_of(i: u32) -> f32 {
    return gas_work[i * 4u + 3u];
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_divergence_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    let here = at.index;
    var divergence = 0.0;
    var pressure = 0.0;
    if (gas_mark_of(here) == GAS_CELL_FLUID) {
        for (var c = 0u; c < 3u; c++) {
            var e = vec3i(0);
            e[c] = 1;
            let front = gas_near(at.brick, at.voxel + e);
            if (front != NONE) {
                divergence += gas_state[front * GAS_WORDS + c] - gas_state[here * GAS_WORDS + c];
            }
        }
        pressure = gas_state[here * GAS_WORDS + GAS_PRESSURE];
    }
    gas_work[here * 4u] = divergence;
    gas_work[here * 4u + 1u] = pressure;
}

/** Uma relaxação da pressão das células da cor `color` (a paridade da soma das coordenadas do voxel). */
fn gas_relax(at: GasVoxel, color: u32) {
    if (!at.live) { return; }
    if ((u32(at.voxel.x + at.voxel.y + at.voxel.z) & 1u) != color) { return; }
    let here = at.index;
    if (gas_mark_of(here) != GAS_CELL_FLUID) { return; }
    var sum = 0.0;
    var open = 0.0;
    for (var c = 0u; c < 3u; c++) {
        var e = vec3i(0);
        e[c] = 1;
        let front = gas_near(at.brick, at.voxel + e);
        if (front == NONE) { continue; }
        let back = gas_near(at.brick, at.voxel - e);
        if (back == NONE) {
            open += 1.0;
        } else if (gas_mark_of(back) != GAS_CELL_SOLID) {
            open += 1.0;
            if (gas_mark_of(back) == GAS_CELL_FLUID) { sum += gas_work[back * 4u + 1u]; }
        }
        if (gas_mark_of(front) != GAS_CELL_SOLID) {
            open += 1.0;
            if (gas_mark_of(front) == GAS_CELL_FLUID) { sum += gas_work[front * 4u + 1u]; }
        }
    }
    if (open == 0.0) { return; }
    let solved = (sum - gas_work[here * 4u]) / open;
    gas_work[here * 4u + 1u] = mix(gas_work[here * 4u + 1u], solved, gas.solve.x);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_relax_red_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    gas_relax(gas_voxel_of(gid3, nwg), 0u);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_relax_black_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    gas_relax(gas_voxel_of(gid3, nwg), 1u);
}

/** A pressão da célula de índice `i` na fronteira aberta: zero fora da caixa e sem bloco. */
fn gas_pressure_of(i: u32) -> f32 {
    if (i == NONE) { return 0.0; }
    if (gas_mark_of(i) != GAS_CELL_FLUID) { return 0.0; }
    return gas_work[i * 4u + 1u];
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_project_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    let here = at.index;
    let solid = gas_mark_of(here) == GAS_CELL_SOLID;
    for (var c = 0u; c < 3u; c++) {
        var e = vec3i(0);
        e[c] = 1;
        let back = gas_near(at.brick, at.voxel - e);
        var wall = solid;
        if (back != NONE) { wall = wall || gas_mark_of(back) == GAS_CELL_SOLID; }
        if (wall) { continue; }
        gas_state[here * GAS_WORDS + c] -= gas_pressure_of(here) - gas_pressure_of(back);
    }
    gas_state[here * GAS_WORDS + GAS_PRESSURE] = gas_pressure_of(here);
}
