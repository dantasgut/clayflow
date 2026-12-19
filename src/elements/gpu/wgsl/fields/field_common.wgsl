// Campo dos fluidos (spec 033, R11): as constantes do campo, os índices dos voxels e as coordenadas. A grade esparsa em
// blocos é a comum (`brick_common.wgsl`, a tabela na instância `_field`): blocos de 8³ voxels de ½ espaçamento de
// partícula, em coordenadas absolutas de mundo (o bloco b cobre [b · 8 · voxel, (b + 1) · 8 · voxel)). Os voxels do
// interior (`brick_interior_at`, os temporários da construção) e os com 2 de borda de cada lado (12³: a amostra
// tricúbica cabe num bloco só, `field_atlas_index`). O que as consultas leem fica num buffer só de palavras de 32 bits
// (`FluidField.data`, uma ligação de storage): o cabeçalho, a tabela e os blocos (com o corpo na palavra do dono), a
// película, o meio dos corpos e, no fim, o atlas dos voxels (uma página por bloco, T060f), nos deslocamentos de
// `fluid_field.limits.zw`.
// Requer: fluid_field (os parâmetros), brick_common.

const FIELD_APRON: i32 = 2;
const FIELD_STRIDE: i32 = 12;
const FIELD_APRON_VOXELS: u32 = 1728u;
// Palavra do cabeçalho com o nível da superfície do quadro (f32): o volume do campo conserva o das partículas.
const FIELD_ISO_WORD: u32 = 7u;
// Ponto fixo do volume somado (voxels) e a correção do nível por quadro: nível × (volume / alvo)^ganho, nos limites.
const FIELD_VOLUME_ONE: f32 = 256.0;
const FIELD_ISO_GAIN: f32 = 1.4;
const FIELD_ISO_MIN: f32 = 0.15;
const FIELD_ISO_MAX: f32 = 0.6;
// Unidade do ponto fixo da densidade (somada por atômicos inteiros: a soma não depende da ordem).
const FIELD_DENSITY_ONE: f32 = 65536.0;

/** As capacidades da tabela de blocos do campo. */
fn brick_layout_field() -> BrickLayout {
    return BrickLayout(fluid_field.sizes.z, fluid_field.limits.y, fluid_field.sizes.y, fluid_field.limits.z);
}

/** Tamanho do voxel (m). */
fn field_voxel() -> f32 {
    return fluid_field.grid.y;
}

/** Lado de um bloco (m). */
fn field_brick_size() -> f32 {
    return fluid_field.grid.y * f32(BRICK_SIDE);
}

/** Bloco que contém o ponto de mundo `p`. */
fn field_brick_of(p: vec3f) -> vec3i {
    return vec3i(floor(p / field_brick_size()));
}

/** Índice do voxel `v` (−2..9 em cada eixo) do bloco `brick` no atlas (a página do bloco, T060f). */
fn field_atlas_index(brick: u32, v: vec3i) -> u32 {
    let a = v + vec3i(FIELD_APRON);
    return brick * FIELD_APRON_VOXELS + u32(a.x + FIELD_STRIDE * (a.y + FIELD_STRIDE * a.z));
}

/** Centro de mundo do voxel `v` (−2..9) do bloco de coordenadas `b`. */
fn field_voxel_center(b: vec3i, v: vec3i) -> vec3f {
    return (vec3f(b * BRICK_SIDE + v) + 0.5) * field_voxel();
}
