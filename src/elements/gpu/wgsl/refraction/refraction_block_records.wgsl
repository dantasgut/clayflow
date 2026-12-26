// O registro de cada bloco 2 × 2 da meia resolução da refração (spec 039 refeita; série por páginas do canal 037,
// spec 042, T047): quem traça o representante de um bloco grava o resultado dele aqui — a cadeia de caminhos
// (`refraction_chain.wgsl`) e a óptica da água ampla (`refraction_sheet.wgsl`) —, e a reconstrução o lê.
// Requer: RefractionBlock, refraction_blocks, refraction_block_pages, refraction_block_clock.

/** O registro do bloco `b`: vazio (o quadro 0) quando a página dele não é da época corrente da série. */
fn refraction_block_get(b: u32) -> RefractionBlock {
    var empty: RefractionBlock;
    if (refraction_block_pages[b] != refraction_block_clock.x) { return empty; }
    return refraction_blocks[b];
}

/** Grava o registro `v` do bloco `b` e carimba a página dele com a época corrente. */
fn refraction_block_set(b: u32, v: RefractionBlock) {
    refraction_blocks[b] = v;
    refraction_block_pages[b] = refraction_block_clock.x;
}

/** O índice do bloco 2×2 do pixel `p` numa tela `size`. */
fn refraction_blocks_index(p: vec2u, size: vec2u) -> u32 {
    let blocks = (size + vec2u(1u)) / 2u;
    let b = p / 2u;
    return b.x + b.y * blocks.x;
}
