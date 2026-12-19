// O gás em grade (spec 047, T057): o formato da grade esparsa de um `GasVolume`. Blocos de 8³ voxels (a tabela comum
// às grades esparsas, `brick_common.wgsl`) em coordenadas de voxel a partir do canto mínimo da caixa do volume (o
// voxel i cobre [i, i + 1) · lado). Grade escalonada: por voxel, `GAS_WORDS` palavras f32 — a velocidade nas três
// faces de baixo dele (u em (i, j + ½, k + ½), v em (i + ½, j, k + ½), w em (i + ½, j + ½, k); m/s), a densidade
// relativa da fumaça e o calor dela (a densidade vezes os kelvins acima da temperatura ambiente: a grandeza que se
// conserva; a temperatura da fumaça é o calor sobre a densidade) no centro, e a pressão do passo anterior (o ponto de partida das
// iterações do seguinte). A palavra do dono de cada bloco guarda as marcas dele; a do cabeçalho, a contagem dos
// blocos.
// Requer: gas (os parâmetros), time, brick_common.

const GAS_WORDS: u32 = 6u;
const GAS_DENSITY: u32 = 3u;
const GAS_HEAT: u32 = 4u;
const GAS_PRESSURE: u32 = 5u;
// As marcas de um bloco: tem fumaça ou calor (os vizinhos dele entram na tabela do passo seguinte) e acabou de entrar
// pelo depósito das partículas (os voxels dele ainda não valem).
const GAS_BLOCK_CONTENT: u32 = 1u;
const GAS_BLOCK_FRESH: u32 = 2u;
// A palavra do dono no cabeçalho da tabela com os blocos alocados.
const GAS_COUNT_WORD: u32 = 6u;
// As medidas do passo (`gas_stats`): a soma da densidade (a parte inteira e a fração, em `GAS_MASS_ONE` avos), a maior
// divergência que sobrou e a maior velocidade (os bits dos f32).
const GAS_STAT_MASS: u32 = 0u;
const GAS_STAT_RESIDUAL: u32 = 1u;
const GAS_STAT_SPEED: u32 = 2u;
const GAS_STAT_MASS_PART: u32 = 3u;
const GAS_MASS_ONE: f32 = 4096.0;
// Palavras por bloco da vizinhança (`gas_links`): os 27 blocos em volta no passo e os 27 das mesmas coordenadas na
// fatia anterior.
const GAS_LINKS: u32 = 54u;
// O ponto fixo das fontes (as somas atômicas do depósito): a densidade e o calor (densidade × kelvin).
const GAS_SOURCE_DENSITY: f32 = 65536.0;
const GAS_SOURCE_HEAT: f32 = 256.0;
// As marcas de uma célula no trabalho do passo: livre, sólida (dentro de um colisor) ou fora da caixa (ar livre).
const GAS_CELL_FLUID: f32 = 0.0;
const GAS_CELL_SOLID: f32 = 1.0;
const GAS_CELL_OPEN: f32 = 2.0;

/** As capacidades da tabela de blocos do gás. */
fn gas_table_layout() -> BrickLayout {
    return BrickLayout(gas.table.x, gas.table.y, gas.size.w, gas.table.z);
}

/** Lado do voxel (m). */
fn gas_voxel() -> f32 {
    return gas.origin.w;
}

/** O tempo do passo do gás (s): os passos da física do quadro de uma vez. */
fn gas_dt() -> f32 {
    return f32(time.steps) * time.stepDt;
}

/** O voxel `cell` está na caixa do volume? */
fn gas_inside(cell: vec3i) -> bool {
    return all(cell >= vec3i(0)) && all(cell < vec3i(gas.size.xyz));
}

/**
 * O bloco `b` é da grade do volume? Os que tocam a caixa e, do lado de lá, o bloco seguinte: as faces de cima dos
 * últimos voxels são dele.
 */
fn gas_brick_inside(b: vec3i) -> bool {
    return all(b >= vec3i(0)) && all(b * BRICK_SIDE <= vec3i(gas.size.xyz));
}

/** O voxel (0..7 em cada eixo) de índice `i` num bloco (x mais rápido). */
fn gas_voxel_at(i: u32) -> vec3i {
    return vec3i(i32(i & 7u), i32((i >> 3u) & 7u), i32(i >> 6u));
}

/** A posição (voxels) do ponto `local` do referencial do bloco `block` (spec 044) na grade do gás. */
fn gas_grid_point(block: vec3i, local: vec3f) -> vec3f {
    return relative_point(block, local, gas.block.xyz, gas.origin.xyz) / gas_voxel();
}
