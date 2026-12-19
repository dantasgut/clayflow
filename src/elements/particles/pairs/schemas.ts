import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';

/**
 * Uma partícula de um corpo de pares (spec 047, US5): `pos` = a posição no domínio e a espécie (w: o índice dela no
 * domínio); `vel` = a velocidade e a massa (w); `acc` = a aceleração do passo e a parte da partícula na energia
 * potencial dos pares (w: metade de cada par); `aux` = a temperatura (x), a taxa com que ela muda pelos pares (y) e a
 * carga (z); `color` = a cor no desenho (a da espécie); `excl_first` e `excl_count` = as exclusões dela (as partículas ligadas a ela, que não interagem com ela
 * pelo par).
 */
export const PairParticleSchema = new StructSchema('PairParticle', {
    pos: FieldType.vec4f,
    vel: FieldType.vec4f,
    acc: FieldType.vec4f,
    aux: FieldType.vec4f,
    /** A cor da partícula no desenho (a da espécie dela; multiplica a do material do corpo). */
    color: FieldType.vec4f,
    /** As exclusões da partícula (spec 047, T091): a primeira no pool `PairExclusion` e quantas. */
    excl_first: FieldType.u32,
    excl_count: FieldType.u32,
    _pad0: FieldType.u32,
    _pad1: FieldType.u32,
});

/** Espécies de um domínio no máximo (o lado da tabela de pares). */
export const PAIR_SPECIES_LIMIT = sharedConstant('PAIR_SPECIES_LIMIT', 16, 'u32');

/** Os tipos de interação de um par de espécies (bits de `PairEntry.ids.x`). */
export const PAIR_KIND = Object.freeze({ lennardJones: 1, coulomb: 2, heat: 4, custom: 8 });

/**
 * A linha da tabela de pares (spec 047, T076): por par de espécies (A, B), `lj` = (ε, σ, corte², o deslocamento da
 * energia no corte); `electric` = (a constante de Coulomb, corte², o deslocamento, a condutância de calor); `reach` =
 * (corte² do calor, corte² da função do autor, o maior corte² do par, 0); `ids` = (os tipos presentes, a chave da
 * função do autor, 0, 0).
 */
export const PairEntrySchema = new StructSchema('PairEntry', {
    lj: FieldType.vec4f,
    electric: FieldType.vec4f,
    reach: FieldType.vec4f,
    ids: FieldType.vec4u,
});

/**
 * Parâmetros do passo dos pares (uniform): `box_min` = o canto mínimo do domínio e o lado da célula da grade (w);
 * `box_size` = as medidas dele e o passo de tempo (w); `grid` = as células por eixo e as partículas (w); `table` = as
 * células por eixo da tabela da grade e as espécies (w); `flags` = (os eixos periódicos em bits, o termostato ligado,
 * as iterações das ligações rígidas, 0); `thermo` = (o fator de atrito do passo e^(−γ·dt), k_B·T alvo, a folga da grade, 0); `tree` = (a constante de
 * Coulomb da soma por árvore, o ângulo de abertura, 0, 0); `tree_ids` = (a soma por árvore ligada, o orçamento de nós
 * por partícula, 0, 0).
 */
export const PairParamsSchema = new StructSchema(
    'PairParams',
    {
        box_min: FieldType.vec4f,
        box_size: FieldType.vec4f,
        grid: FieldType.vec4u,
        table: FieldType.vec4u,
        flags: FieldType.vec4u,
        thermo: FieldType.vec4f,
        tree: FieldType.vec4f,
        tree_ids: FieldType.vec4u,
    },
    { addressSpace: 'uniform' },
);

/**
 * As medidas do passo (`pair_stats`): os passos dados; o maior deslocamento desde a grade (os bits do f32, ao quadrado);
 * e, da soma por árvore no quadro, as descidas cortadas pelo orçamento e os nós visitados.
 */
export const PAIR_STAT = Object.freeze({ steps: 0, moved: 1, treeCut: 2, treeVisited: 3 });

/** A marca da ligação rígida (`PairBond.flags`): resolvida como restrição, não como força. */
export const PAIR_BOND_RIGID = sharedConstant('PAIR_BOND_RIGID', 1, 'u32');

/** Exclusões lidas por partícula no máximo (o orçamento do laço em `pair_forces.wgsl`). */
export const PAIR_EXCLUSION_LIMIT = sharedConstant('PAIR_EXCLUSION_LIMIT', 32, 'u32');

/**
 * Uma ligação de distância entre duas partículas de pares (spec 047, T088): `i`/`j` = os slots delas (resolvidos pela
 * C2); `rest` = a distância de repouso; `stiffness` = a rigidez do potencial harmônico ½·k·(d − d₀)²; `color` = a cor
 * dela entre as rígidas (as da mesma cor não compartilham partícula); `flags` = `PAIR_BOND_RIGID`; `lambda` = o
 * multiplicador acumulado no passo (escrito pela GPU).
 */
export const PairBondSchema = new StructSchema('PairBond', {
    i: FieldType.u32,
    j: FieldType.u32,
    rest: FieldType.f32,
    stiffness: FieldType.f32,
    color: FieldType.u32,
    flags: FieldType.u32,
    lambda: FieldType.f32,
    _pad0: FieldType.u32,
    /** A direção da ligação no começo do passo (de `j` até `i`, sem normalizar), escrita pela GPU para as rígidas. */
    start: FieldType.vec4f,
});

/**
 * Uma ligação de ângulo (spec 047, T088): `j` é o vértice, entre `i` e `k`; `rest` = o ângulo de repouso (rad);
 * `stiffness` = a rigidez de ½·k·(θ − θ₀)².
 */
export const PairAngleSchema = new StructSchema('PairAngle', {
    i: FieldType.u32,
    j: FieldType.u32,
    k: FieldType.u32,
    _pad0: FieldType.u32,
    rest: FieldType.f32,
    stiffness: FieldType.f32,
    _pad1: FieldType.f32,
    _pad2: FieldType.f32,
});

/**
 * Uma ligação de torção (spec 047, T088): o ângulo entre os planos `i–j–k` e `j–k–l`, em torno de `j–k`; o potencial
 * periódico `stiffness`·(1 + cos(`multiplicity`·φ − `phase`)).
 */
export const PairTorsionSchema = new StructSchema('PairTorsion', {
    i: FieldType.u32,
    j: FieldType.u32,
    k: FieldType.u32,
    l: FieldType.u32,
    phase: FieldType.f32,
    stiffness: FieldType.f32,
    multiplicity: FieldType.f32,
    _pad0: FieldType.f32,
});

/**
 * A faixa das ligações rígidas de um corpo (spec 047, T090): o começo delas no pool `PairBond`, quantas, e as cores
 * (escritas pela coloração na GPU, que as ordena por cor).
 */
export const PairBondRangeSchema = new StructSchema('PairBondRange', {
    first: FieldType.u32,
    count: FieldType.u32,
    colors: FieldType.u32,
    _pad0: FieldType.u32,
});

/** O teto das cores das ligações rígidas de um corpo (`PAIR_RIGID_COLORS`, `bond_rigid.wgsl`). */
export const PAIR_RIGID_COLORS = 16;

/** Uma exclusão (spec 047, T091): o slot da outra partícula, na lista da partícula que a exclui. */
export const PairExclusionSchema = new StructSchema('PairExclusion', {
    other: FieldType.u32,
});
