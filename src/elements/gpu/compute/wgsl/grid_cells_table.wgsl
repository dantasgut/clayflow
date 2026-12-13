// Função da célula por tabela periódica num domínio (spec 034): os itens são os registros de um pool de partículas (a
// posição nos três primeiros f32 de cada registro, `particle_stride` f32 por registro), com o bitset de vivos. A
// coordenada da grade do domínio cai na célula da tabela pelo resto (`ns_table_cell`); as partículas distantes que caem
// na mesma célula saem pela distância na busca.

fn grid_item_count() -> u32 {
    return ns_params.particle_count;
}

fn grid_bucket(i: u32) -> u32 {
    // Slot livre (faixa liberada): fora da grade, nunca vizinho de ninguém.
    if (!pool_live(live[i >> 5u], i)) { return NONE; }
    let stride = ns_params.particle_stride;
    let p = vec3f(particle_data[i * stride], particle_data[i * stride + 1u], particle_data[i * stride + 2u]);
    let table = vec3u(ns_params.grid_x, ns_params.grid_y, ns_params.grid_z);
    let domain = vec3u(ns_params.domain_x, ns_params.domain_y, ns_params.domain_z);
    let q = vec3i(floor((p - ns_params.origin) / ns_params.cell_size));
    let cell = ns_table_cell(q, domain, table);
    // Fora do domínio → a célula extra depois da tabela: nunca vizinha de ninguém, mas na ordem por célula (quem roda
    // nessa ordem a processa).
    if (cell == NONE) { return table.x * table.y * table.z; }
    return cell;
}

// Células que a ordenação visita: a extra (a última: as partículas fora do domínio) não é visitada pela busca e fica
// na ordem de chegada (podem ser milhares, e a ordenação é de um thread por célula).
fn grid_sort_cells() -> u32 {
    return ns_params.cell_count - 1u;
}
