// O que a inserção comum das tabelas de blocos (`brick_insert`, na instância `_field`) pede ao campo dos fluidos: a
// vista atômica do buffer das consultas e o contador dos blocos (o registro 0 de `field_counts`).
// Requer: brick_common, field_data_atomic, field_counts_write.

/** A troca atômica do balde vazio pela chave: o valor antigo e 1 se trocou. */
fn brick_claim_field(w: u32, key: u32) -> vec2u {
    let old = atomicCompareExchangeWeak(&field_data_atomic[w], BRICK_EMPTY, key);
    return vec2u(old.old_value, u32(old.exchanged));
}

fn brick_store_field(w: u32, value: u32) {
    atomicStore(&field_data_atomic[w], value);
}

/** Soma `n` ao contador dos blocos e devolve o valor antigo. */
fn brick_take_field(n: u32) -> u32 {
    return atomicAdd(&field_counts[0], n);
}
