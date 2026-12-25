// Nó `set.cells` (spec 050): o campo em grade — `levels` níveis de largura × altura amostras, o nível l com o lado da
// célula dobrado l vezes, todos em volta do mesmo centro. O centro vem da regra `cells_center` (pronto: o parâmetro
// `center`) e é preso à grade de cada nível (múltiplos de duas células dele): o nível só muda de lugar quando o centro
// anda duas células, e as amostras caem sempre nos mesmos pontos do plano. A amostra (x, y) do nível l fica em
// origem + (x, y) · célula e tem o índice l · largura · altura + y · largura + x.
//
// Uma invocação por nível grava o registro da grade dele: `fresh` = 1 se o nível mudou de lugar desde a última
// gravação, se os valores do grafo mudaram (`generation`) ou se o campo muda com o tempo (`always`), senão 0 — os nós
// seguintes pulam o nível que não mudou. Com `reach` > 0 a célula cresce com a altura do centro sobre o plano do campo.
// Requer: set_common, cells_params, cell_grid_out, cells_center.

@compute @workgroup_size(SCAN_GROUP)
fn cells_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let level = set_invocation(gid, nwg);
    if (level >= cells_params.levels) { return; }
    let center = cells_center(vec3f(cells_params.center_x, 0.0, cells_params.center_z), vec3f(0.0, 1.0, 0.0), vec2f(0.0), level);
    // O detalhe pela altura: a cada vez que a altura do centro sobre o plano do campo dobra além de `reach`, a célula de
    // todos os níveis dobra.
    var coarser = 0u;
    if (cells_params.reach > 0.0) {
        coarser = u32(clamp(floor(log2(max(abs(center.y - cells_params.ground) / cells_params.reach, 1.0))), 0.0, 12.0));
    }
    let cell = cells_params.cell * f32(1u << (level + coarser));
    // Com um nível só o centro fica onde foi dado; com vários, preso à grade do nível (os de cima encaixam nos de baixo).
    var snapped = center.xz;
    if (cells_params.levels > 1u) { snapped = floor(center.xz / (2.0 * cell)) * (2.0 * cell); }
    let origin = snapped - 0.5 * vec2f(f32(cells_params.width - 1u), f32(cells_params.height - 1u)) * cell;
    let before = cell_grid_out[level];
    let same = before.width == cells_params.width && before.height == cells_params.height
        && before.cell == cell && before.origin_x == origin.x && before.origin_z == origin.y
        && before.generation == cells_params.generation && cells_params.always == 0u;
    cell_grid_out[level] = CellGrid(
        cells_params.width, cells_params.height, cell, select(1u, 0u, same),
        origin.x, origin.y, cells_params.generation, level,
    );
}
