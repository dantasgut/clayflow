// O que cada bloco do gás tem no fim do passo (spec 047, T058, T063): uma invocação por voxel, reduzida no grupo (um
// atômico global por grupo, não por voxel). O bloco com fumaça ou calor acima dos limiares do volume leva a marca (os
// vizinhos dele entram na tabela do passo seguinte). E as medidas do passo (`gas_stats`, zeradas na limpeza da tabela):
// a soma da densidade do volume (a conservação; ponto fixo em duas palavras — a parte inteira e a fração, em
// `GAS_MASS_ONE` avos), a maior divergência que sobrou depois da projeção (em velocidade: a soma das diferenças das
// faces de um voxel, m/s) e a maior velocidade de uma face (m/s).
// Requer: WORKGROUP_SIZE, NONE, gas, gas_common, gas_near, a tabela `_gas_live`, gas_state_read, gas_work, gas_stats.

// As medidas do grupo: a densidade de cada voxel (somada em f32 por uma invocação), a marca de conteúdo, e os bits da
// maior divergência e da maior velocidade (os f32 não negativos ordenam como os inteiros dos mesmos bits).
var<workgroup> gas_wg_density: array<f32, WORKGROUP_SIZE>;
var<workgroup> gas_wg_stats: array<atomic<u32>, 4>;

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_content_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    if (lid < 4u) { atomicStore(&gas_wg_stats[lid], 0u); }
    workgroupBarrier();
    let here = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let brick = here / BRICK_VOXELS;
    let live = brick < min(atomicLoad(&gas_table_live[GAS_COUNT_WORD]), gas.size.w);
    gas_wg_density[lid] = 0.0;
    if (live) {
        let i = here * GAS_WORDS;
        let density = gas_state_read[i + GAS_DENSITY];
        gas_wg_density[lid] = density;
        if (density > gas.rates.z || abs(gas_state_read[i + GAS_HEAT]) > gas.rates.w) {
            atomicStore(&gas_wg_stats[1], 1u);
        }
        if (gas_work[here * 4u + 3u] == GAS_CELL_FLUID) {
            var divergence = 0.0;
            var fastest = 0.0;
            for (var c = 0u; c < 3u; c++) {
                var e = vec3i(0);
                e[c] = 1;
                let front = gas_near(brick, gas_voxel_at(here % BRICK_VOXELS) + e);
                fastest = max(fastest, abs(gas_state_read[i + c]));
                if (front != NONE) { divergence += gas_state_read[front * GAS_WORDS + c] - gas_state_read[i + c]; }
            }
            atomicMax(&gas_wg_stats[2], bitcast<u32>(abs(divergence)));
            atomicMax(&gas_wg_stats[3], bitcast<u32>(fastest));
        }
    }
    workgroupBarrier();
    // Os 64 voxels de um grupo são do mesmo bloco (512 = 8 grupos).
    if (lid == 0u && live) {
        var total = 0.0;
        for (var k = 0u; k < WORKGROUP_SIZE; k++) { total += gas_wg_density[k]; }
        total = max(total, 0.0);
        atomicAdd(&gas_stats[GAS_STAT_MASS], u32(floor(total)));
        atomicAdd(&gas_stats[GAS_STAT_MASS_PART], u32(fract(total) * GAS_MASS_ONE + 0.5));
        if (atomicLoad(&gas_wg_stats[1]) != 0u) {
            atomicOr(&gas_table_live[brick_word_gas_live(brick) + 3u], GAS_BLOCK_CONTENT);
        }
        atomicMax(&gas_stats[GAS_STAT_RESIDUAL], atomicLoad(&gas_wg_stats[2]));
        atomicMax(&gas_stats[GAS_STAT_SPEED], atomicLoad(&gas_wg_stats[3]));
    }
}
