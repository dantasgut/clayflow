// Grade hash espacial ilimitada (spec 007): célula de um ponto e o seu balde na tabela. Distintas células podem cair no
// mesmo balde; quem consulta aceita um item só se a célula dele for a consultada (sem duplicatas nem perdas).

fn sh_cell(p: vec3f, cell_size: f32) -> vec3i {
    return vec3i(floor(p / cell_size));
}

/**
 * O índice global da célula do ponto em duas partes `(block, local)` (spec 044), com o lado da célula potência de dois até
 * `BLOCK_SIZE`: o bloco vezes as células por bloco mais a célula da parte local — inteiros exatos a qualquer distância da
 * origem (o índice dá a volta em 2³², como o hash). No bloco 0, a célula de `sh_cell`.
 */
fn sh_cell_block(local: vec3f, block: vec3i, cell_size: f32) -> vec3i {
    return block * i32(BLOCK_SIZE / cell_size) + vec3i(floor(local / cell_size));
}

fn sh_hash(c: vec3i, mask: u32) -> u32 {
    return hash_cell(bitcast<vec3u>(c)) & mask;
}
