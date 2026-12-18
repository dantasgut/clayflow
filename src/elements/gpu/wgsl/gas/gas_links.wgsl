// A vizinhança dos blocos do gás (spec 047, T058): por bloco do passo, os índices dos 27 em volta (ele mesmo no meio;
// `NONE` onde não há bloco) e os dos 27 das mesmas coordenadas na fatia anterior — o estado de onde o gás vem (a
// advecção chega a ele sem buscar na tabela) e as fontes que o depósito das partículas deixou no bloco.
// Requer: WORKGROUP_SIZE, NONE, gas, gas_common, as tabelas `_gas` e `_gas_prev` (leitura), gas_links_write.

/** Blocos alocados no passo (a contagem limitada à capacidade). */
fn gas_brick_count() -> u32 {
    return min(gas_table[GAS_COUNT_WORD], gas.size.w);
}

/** Uma invocação por (bloco, vizinho). */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_links_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let i = t / 27u;
    let k = t % 27u;
    if (i >= gas_brick_count()) { return; }
    let b = brick_at_gas(i).xyz + vec3i(i32(k % 3u) - 1, i32((k / 3u) % 3u) - 1, i32(k / 9u) - 1);
    gas_links[i * GAS_LINKS + k] = select(brick_find_gas(b), i, k == 13u);
    gas_links[i * GAS_LINKS + 27u + k] = brick_find_gas_prev(b);
}
