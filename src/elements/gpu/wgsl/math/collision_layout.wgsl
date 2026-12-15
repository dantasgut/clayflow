// O índice das formas da cena de colisão (spec 046, R3 e R4): um buffer de palavras `u32` com o cabeçalho, a tabela de
// formas e, na grade, as células e os itens. Um buffer só: quem colide o liga numa ligação de storage.
//
// Cabeçalho (`COLLISION_INDEX_HEADER` palavras):
//   0 formas · 1 modo (`COLLISION_MODE_*`) · 2 níveis ocupados (um bit por nível) · 3 máscara da tabela de células ·
//   4 início das células · 5 início dos itens · 6 medida da maior forma do último nível (bits de f32) ·
//   7 fim das primeiras formas sem caixa finita (os planos) · 8 início das últimas sem caixa finita (as superfícies:
//   o campo delas continua fora da caixa)
// Forma `k` (`COLLISION_SHAPE_WORDS` palavras a partir de `COLLISION_INDEX_HEADER + k · COLLISION_SHAPE_WORDS`), na
// numeração comum dos colliders (planos, caixas, esferas, cápsulas, cilindros, cones, as sem pool de tipo — o casco
// convexo e as filhas das composições —, superfícies):
//   0..2 canto mínimo da caixa envolvente, local ao bloco (f32) · 3 tipo (`COLLISION_SHAPE_*`) ·
//   4..6 canto máximo (f32) · 7 slot no pool do tipo · 8..10 bloco (i32) · 11 corpo dono (`NONE`: parado) ·
//   12 nível na grade (`NONE`: fora dela, visitada sempre) · 13 camada · 14 máscara · 15 superfície física ·
//   16..18 o centro da forma (no corpo dono; no bloco, se parada) · 20..23 a rotação da forma no corpo (quatérnio) ·
//   24..27 as medidas (`collision_shapes.wgsl`; o plano: a normal e o deslocamento) ·
//   28..31 dados do tipo (28: o casco na arena de cascos, `collision_hull.wgsl`)
// A geometria vem toda daqui: quem colide não liga os pools dos colliders.
// Célula `b` (duas palavras a partir do início das células): o início dela nos itens e a contagem. Item: uma forma.

const COLLISION_INDEX_HEADER: u32 = 16u;
const COLLISION_SHAPE_WORDS: u32 = 32u;

const COLLISION_HEAD_COUNT: u32 = 0u;
const COLLISION_HEAD_MODE: u32 = 1u;
const COLLISION_HEAD_LEVELS: u32 = 2u;
const COLLISION_HEAD_MASK: u32 = 3u;
const COLLISION_HEAD_CELLS: u32 = 4u;
const COLLISION_HEAD_ITEMS: u32 = 5u;
const COLLISION_HEAD_TOP_EXTENT: u32 = 6u;
const COLLISION_HEAD_HEAD_END: u32 = 7u;
const COLLISION_HEAD_TAIL_START: u32 = 8u;

const COLLISION_WORD_MIN: u32 = 0u;
const COLLISION_WORD_TYPE: u32 = 3u;
const COLLISION_WORD_MAX: u32 = 4u;
const COLLISION_WORD_SLOT: u32 = 7u;
const COLLISION_WORD_BLOCK: u32 = 8u;
const COLLISION_WORD_OWNER: u32 = 11u;
const COLLISION_WORD_LEVEL: u32 = 12u;
const COLLISION_WORD_LAYER: u32 = 13u;
const COLLISION_WORD_MASK: u32 = 14u;
const COLLISION_WORD_SURFACE: u32 = 15u;
const COLLISION_WORD_CENTER: u32 = 16u;
const COLLISION_WORD_ENTITY: u32 = 19u;
const COLLISION_WORD_ROTATION: u32 = 20u;
const COLLISION_WORD_DIMS: u32 = 24u;
const COLLISION_WORD_EXTRA: u32 = 28u;

// Todas as formas visitadas (poucas na cena): a ordem é a da numeração comum.
const COLLISION_MODE_DIRECT: u32 = 0u;
// A grade por níveis: as formas de caixa finita pela célula do canto mínimo no nível do tamanho delas.
const COLLISION_MODE_GRID: u32 = 1u;

const COLLISION_SHAPE_PLANE: u32 = 0u;
const COLLISION_SHAPE_BOX: u32 = 1u;
const COLLISION_SHAPE_SPHERE: u32 = 2u;
const COLLISION_SHAPE_SURFACE: u32 = 3u;
const COLLISION_SHAPE_CAPSULE: u32 = 4u;
const COLLISION_SHAPE_CYLINDER: u32 = 5u;
const COLLISION_SHAPE_CONE: u32 = 6u;
const COLLISION_SHAPE_CONVEX: u32 = 7u;

// ── A grade por níveis ────────────────────────────────────────────────────────────────────────────────────────────
// O lado da célula do nível `L` é 2^(L + COLLISION_LEVEL_BASE) m: de ~2 mm (nível 0) a ~4 000 km (nível 31). A forma
// vai para o menor nível cuja célula cobre a maior medida da caixa dela, na célula do canto mínimo: ocupa no máximo
// duas células por eixo, e quem procura as formas perto de um ponto visita as células de `p − alcance − célula` a
// `p + alcance`.

const COLLISION_LEVELS: u32 = 32u;
const COLLISION_LEVEL_BASE: i32 = -9;
// O nível cuja célula é o bloco (`BLOCK_SIZE` = 2^10 m).
const COLLISION_BLOCK_LEVEL: u32 = 19u;

fn collision_level_size(level: u32) -> f32 {
    return ldexp(1.0, i32(level) + COLLISION_LEVEL_BASE);
}

// O menor nível cuja célula cobre `extent` (o último, para o que passa dele).
fn collision_level_of(extent: f32) -> u32 {
    // extent = fração · 2^exp, fração em [0,5, 1): 2^exp ≥ extent.
    let e = frexp(max(extent, 1.0e-30)).exp;
    return u32(clamp(e - COLLISION_LEVEL_BASE, 0, i32(COLLISION_LEVELS) - 1));
}

// A célula do ponto `(block, local)` no nível `level`: inteiros exatos a qualquer distância da origem (spec 044).
fn collision_cell_of(local: vec3f, block: vec3i, level: u32) -> vec3i {
    if (level <= COLLISION_BLOCK_LEVEL) { return sh_cell_block(local, block, collision_level_size(level)); }
    // Célula maior que o bloco: o bloco do ponto (a parte local pode passar de um bloco) dividido pelos blocos por célula.
    return (block + vec3i(floor(local / BLOCK_SIZE))) >> vec3u(level - COLLISION_BLOCK_LEVEL);
}

// O balde da célula de um nível na tabela: células de níveis diferentes não se confundem pela conta do espalhamento, e
// quem lê um balde confere o nível e a célula do item.
fn collision_bucket(cell: vec3i, level: u32, mask: u32) -> u32 {
    return sh_hash(cell + vec3i(i32(level) * 7919), mask);
}
