import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';

/**
 * Uma partícula de um corpo de pares (spec 047, US5): `pos` = a posição no domínio e a espécie (w: o índice dela no
 * domínio); `vel` = a velocidade e a massa (w); `acc` = a aceleração do passo e a parte da partícula na energia
 * potencial dos pares (w: metade de cada par); `aux` = a temperatura (x), a taxa com que ela muda pelos pares (y) e a
 * carga (z).
 */
export const PairParticleSchema = new StructSchema('PairParticle', {
    pos: FieldType.vec4f,
    vel: FieldType.vec4f,
    acc: FieldType.vec4f,
    aux: FieldType.vec4f,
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
 * 0, 0); `thermo` = (o fator de atrito do passo e^(−γ·dt), k_B·T alvo, a folga da grade, 0).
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
    },
    { addressSpace: 'uniform' },
);

/** As medidas do passo (`pair_stats`): os passos dados e o maior deslocamento desde a grade (os bits do f32, ao quadrado). */
export const PAIR_STAT = Object.freeze({ steps: 0, moved: 1 });
