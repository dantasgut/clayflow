// Os endereços da tabela de blocos de um dono (spec 047, T057; instanciado por dono, `brickTable`): o balde de um
// bloco e as palavras da tabela, da dos superblocos e dos blocos.
// Requer: brick_common, hash_address e, do dono, `brick_layout() -> BrickLayout`.

/** Balde inicial de uma chave na tabela. */
fn brick_bucket(b: vec3i) -> u32 {
    return hash_cell(bitcast<vec3u>(b)) & brick_layout().mask;
}

/** Palavra da chave do balde `slot` (o índice do bloco vem na seguinte). */
fn brick_key_word(slot: u32) -> u32 {
    return BRICK_HEADER_WORDS + 2u * slot;
}

/** Máscara da tabela de superblocos (¼ da dos blocos). */
fn brick_super_mask() -> u32 {
    return (brick_layout().mask + 1u) / 4u - 1u;
}

/** Palavra da chave do balde `slot` da tabela de superblocos (logo depois da dos blocos). */
fn brick_super_word(slot: u32) -> u32 {
    return BRICK_HEADER_WORDS + 2u * (brick_layout().mask + 1u) + slot;
}

/** Balde inicial de um superbloco. */
fn brick_super_bucket(s: vec3i) -> u32 {
    return hash_cell(bitcast<vec3u>(s)) & brick_super_mask();
}

/** Primeira palavra do bloco `brick` (x, y, z e a palavra do dono). */
fn brick_word(brick: u32) -> u32 {
    return brick_layout().bricks + 4u * brick;
}
