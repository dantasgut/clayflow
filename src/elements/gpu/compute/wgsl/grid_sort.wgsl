// Grade de pontos (spec 046, R5), etapa opcional: ordena por índice os itens de cada célula (spec 008). O espalhamento
// por contador atômico deixa a ordem dentro da célula variar entre execuções; ordenada, quem percorre as células numa
// ordem fixa tem resultado determinístico. Uma invocação por célula, inserção no próprio segmento.
//
// Orçamento: a inserção cobre os `GRID_SORT_MAX` primeiros itens da célula; o que passa disso fica na ordem de chegada,
// depois dos ordenados (a célula com milhares de itens é domínio degenerado, e a inserção é quadrática num thread). A
// maior célula acima do teto vai para o contador de estouro (`grid_overflow.sort_peak`), que o estágio lê e avisa.

const GRID_SORT_MAX: u32 = 1024u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn grid_sort_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let cell = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (cell >= grid_sort_cells()) { return; }
    let start = cell_start[cell];
    let full = cell_count_buf[cell];
    if (full > GRID_SORT_MAX) { atomicMax(&grid_overflow.sort_peak, full); }
    let count = min(full, GRID_SORT_MAX);
    for (var a = 1u; a < count; a++) {
        let value = cell_items[start + a];
        var b = a;
        while (b > 0u && cell_items[start + b - 1u] > value) {
            cell_items[start + b] = cell_items[start + b - 1u];
            b--;
        }
        cell_items[start + b] = value;
    }
}
