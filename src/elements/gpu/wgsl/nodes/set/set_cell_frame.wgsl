// A célula em avaliação numa regra de campo em grade (spec 050): a coluna e a linha dela, o tamanho da grade, o lado
// da célula do nível (m) e o índice da primeira célula do nível dela, à mão dos nós que leem as células vizinhas. O programa do nó as preenche
// antes de avaliar a regra.
var<private> cell_coord: vec2i;
var<private> cell_extent: vec2i;
var<private> cell_base: u32;
var<private> cell_level: u32;
var<private> cell_size: f32;

// O índice da célula vizinha a `offset` colunas e linhas, no mesmo nível; fora da grade, a célula da borda mais perto.
fn cell_neighbor_index(offset: vec2i) -> u32 {
    let c = clamp(cell_coord + offset, vec2i(0), cell_extent - vec2i(1));
    return cell_base + u32(c.y * cell_extent.x + c.x);
}
