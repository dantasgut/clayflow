/**
 * O grupo de rodadas da geometria (spec 049, FR-023): o estágio dos grafos que consultam a cena (`GraphQueryFlow`, o
 * solver do grupo) e os estágios que refazem a cena entre as rodadas dele (os acopladores: a composição das matrizes de
 * mundo das cópias e a estrutura de raios). É um grupo de subpassos da ordem do quadro (spec 045, `Substeps.ts`).
 */
export const GEOMETRY_ROUNDS = 'geometryRounds';
