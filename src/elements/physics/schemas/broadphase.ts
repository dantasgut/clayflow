import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

// Os pares candidatos entre formas (spec 046, R4 e R6): o par, os parâmetros e as contagens por classe.

/** Um par candidato: a forma A (de um corpo que se move; com os dois se movendo, a de menor índice) e a forma B. */
export const CollisionPairSchema = new StructSchema('CollisionPair', {
    a: FieldType.u32,
    b: FieldType.u32,
});

/** As classes de par (a tabela de `collision_pair.wgsl`), na ordem das listas. */
export const COLLISION_CLASS = Object.freeze({
    /** Uma das formas é esfera. */
    point: 0,
    /** Uma é cápsula (e nenhuma é esfera). */
    segment: 1,
    /** Caixa e casco sem arredondamento. */
    polyhedra: 2,
    /** O resto: cilindro, cone, caixa e casco arredondados. */
    convex: 3,
});

/** Quantas classes de par há (uma lista de pares e uma entrada do despacho indireto por classe). */
export const COLLISION_CLASSES = 4;

/**
 * Parâmetros dos pares candidatos e da fase estreita (uniform `collision_pairs`): a capacidade de pares por classe, a
 * margem do movimento do intervalo (`margin_scale × (|v| + |ω|·R) · dt + skin`), o eixo da varredura e poda, a
 * capacidade da lista de contatos e se o contato é previsto (as formas que vão se tocar no intervalo).
 */
export const CollisionPairParamsSchema = new StructSchema(
    'CollisionPairParams',
    {
        pair_capacity: FieldType.u32,
        /**
         * Procuras de pares por passo: o intervalo entre duas (a duração do passo dividida por isto) sai do relógio da
         * cena (`time_substep_dt`). O solver de corpos procura uma vez por passo.
         */
        substeps: FieldType.u32,
        margin_scale: FieldType.f32,
        skin: FieldType.f32,
        /** O eixo da varredura e poda (0 x, 1 y, 2 z). */
        axis: FieldType.u32,
        /** Contatos que cabem na lista. */
        max_contacts: FieldType.u32,
        /** ≠ 0: o contato entre formas que vão se tocar no intervalo é criado antes do toque. */
        predictive: FieldType.u32,
        _pad0: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * As contagens dos pares (palavras atômicas, zeradas a cada procura): os pares de cada classe, os que não couberam e
 * a maior margem de movimento do intervalo (os bits de um f32 positivo).
 */
export const CollisionPairCountsSchema = new StructSchema('CollisionPairCounts', {
    point: FieldType.u32,
    segment: FieldType.u32,
    polyhedra: FieldType.u32,
    convex: FieldType.u32,
    overflow: FieldType.u32,
    margin: FieldType.u32,
    _pad0: FieldType.u32,
    _pad1: FieldType.u32,
});

/** Os argumentos do despacho indireto da fase estreita: uma entrada (x, y, z de grupos de trabalho) por classe de par. */
export const CollisionPairArgsSchema = new StructSchema('CollisionPairArgs', {
    point: FieldType.vec4u,
    segment: FieldType.vec4u,
    polyhedra: FieldType.vec4u,
    convex: FieldType.vec4u,
});
