// O que a tabela de blocos comum (`brickTable`, na instância `_gas_live`) pede ao gás na fatia que está sendo escrita:
// a vista atômica dela (`gas_table_live`), com a contagem dos blocos no cabeçalho.
// Requer: brick_common, gas_common, gas_table_live.

fn brick_layout_gas_live() -> BrickLayout {
    return gas_table_layout();
}

fn brick_load_gas_live(w: u32) -> u32 {
    return atomicLoad(&gas_table_live[w]);
}

/** A troca atômica do balde vazio pela chave: o valor antigo e 1 se trocou. */
fn brick_claim_gas_live(w: u32, key: u32) -> vec2u {
    let old = atomicCompareExchangeWeak(&gas_table_live[w], BRICK_EMPTY, key);
    return vec2u(old.old_value, u32(old.exchanged));
}

fn brick_store_gas_live(w: u32, value: u32) {
    atomicStore(&gas_table_live[w], value);
}

/** Soma `n` à contagem dos blocos e devolve o valor antigo. */
fn brick_take_gas_live(n: u32) -> u32 {
    return atomicAdd(&gas_table_live[GAS_COUNT_WORD], n);
}
