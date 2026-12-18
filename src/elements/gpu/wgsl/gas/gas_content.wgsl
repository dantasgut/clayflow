// O que cada bloco do gás tem no fim do passo (spec 047, T058, T063): uma invocação por bloco percorre os voxels dele.
// O bloco com fumaça ou calor acima dos limiares do volume leva a marca (os vizinhos dele entram na tabela do passo
// seguinte). E as medidas do passo (`gas_stats`, zeradas na limpeza da tabela): a soma da densidade do volume (ponto
// fixo: a conservação), a maior divergência que sobrou depois da projeção (em velocidade: a soma das diferenças das
// faces de um voxel, m/s) e a maior velocidade de uma face (m/s).
// Requer: WORKGROUP_SIZE, NONE, gas, gas_common, gas_near, a tabela `_gas_live`, gas_state_read, gas_work, gas_stats.

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_content_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let brick = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (brick >= min(atomicLoad(&gas_table_live[GAS_COUNT_WORD]), gas.size.w)) { return; }
    var total = 0.0;
    var content = false;
    var residual = 0.0;
    var fastest = 0.0;
    for (var v = 0u; v < BRICK_VOXELS; v++) {
        let here = brick * BRICK_VOXELS + v;
        let i = here * GAS_WORDS;
        let density = gas_state_read[i + GAS_DENSITY];
        total += density;
        content = content || density > gas.rates.z || abs(gas_state_read[i + GAS_HEAT]) > gas.rates.w;
        if (gas_work[here * 4u + 3u] != GAS_CELL_FLUID) { continue; }
        var divergence = 0.0;
        for (var c = 0u; c < 3u; c++) {
            var e = vec3i(0);
            e[c] = 1;
            let front = gas_near(brick, gas_voxel_at(v) + e);
            fastest = max(fastest, abs(gas_state_read[i + c]));
            if (front != NONE) { divergence += gas_state_read[front * GAS_WORDS + c] - gas_state_read[i + c]; }
        }
        residual = max(residual, abs(divergence));
    }
    if (content) { atomicOr(&gas_table_live[brick_word_gas_live(brick) + 3u], GAS_BLOCK_CONTENT); }
    atomicAdd(&gas_stats[GAS_STAT_MASS], u32(max(total, 0.0) * GAS_MASS_ONE + 0.5));
    // Os f32 não negativos ordenam como os inteiros dos mesmos bits.
    atomicMax(&gas_stats[GAS_STAT_RESIDUAL], bitcast<u32>(residual));
    atomicMax(&gas_stats[GAS_STAT_SPEED], bitcast<u32>(fastest));
}
