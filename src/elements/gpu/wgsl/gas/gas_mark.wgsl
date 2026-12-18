// A tabela de blocos do passo do gás (spec 047, T057, T058): refeita a cada passo, como a do campo dos fluidos.
// `gas_clear_main` esvazia a fatia do passo; `gas_mark_main` põe nela cada bloco da fatia anterior que tem fumaça ou
// calor e os 26 em volta dele (o gás só avança um bloco por passo), dentro da caixa do volume — os que ficaram vazios e
// longe saem. O estado não é copiado: a advecção o busca na fatia anterior. Uma invocação por (bloco anterior, vizinho);
// o índice dos blocos vem da inserção comum (`brick_insert`, na instância `_gas_live`).
// A limpeza também zera as medidas do passo (`gas_stats`).
// Requer: WORKGROUP_SIZE, NONE, gas, gas_common, a tabela `_gas_live` (inserção), a `_gas_prev` (leitura), gas_stats.

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i == 0u) {
        for (var k = 0u; k < 3u; k++) {
            atomicStore(&gas_table_live[k], brick_ordered(2147483647));
            atomicStore(&gas_table_live[k + 3u], brick_ordered(-2147483647));
        }
        atomicStore(&gas_table_live[GAS_COUNT_WORD], 0u);
        for (var k = 0u; k < 4u; k++) { atomicStore(&gas_stats[k], 0u); }
    }
    if (i > gas.table.x) { return; }
    atomicStore(&gas_table_live[brick_key_word_gas_live(i)], BRICK_EMPTY);
    atomicStore(&gas_table_live[brick_key_word_gas_live(i) + 1u], NONE);
    if (i <= brick_super_mask_gas_live()) { atomicStore(&gas_table_live[brick_super_word_gas_live(i)], BRICK_EMPTY); }
}

@compute @workgroup_size(BRICK_INSERT_GROUP_gas_live)
fn gas_mark_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    brick_insert_begin_gas_live(lid);
    workgroupBarrier();
    let t = gid3.x + gid3.y * nwg.x * BRICK_INSERT_GROUP_gas_live;
    let brick = t / 27u;
    let k = t % 27u;
    if (brick < min(gas_table_prev[GAS_COUNT_WORD], gas.size.w)) {
        let origin = brick_at_gas_prev(brick);
        if ((u32(origin.w) & GAS_BLOCK_CONTENT) != 0u) {
            let b = origin.xyz + vec3i(i32(k % 3u) - 1, i32((k / 3u) % 3u) - 1, i32(k / 9u) - 1);
            if (gas_brick_inside(b)) { brick_insert_once_gas_live(b, 0u); }
        }
    }
    brick_allocate_won_gas_live(lid);
}
