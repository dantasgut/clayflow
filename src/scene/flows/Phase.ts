/**
 * Rótulo de fase de um Flow (spec 043): `physics` (integração e colisões), `transform` (transformações de mundo e
 * geometria), `shadow` (luz e sombra), `forward` (desenho), `post` (pós-processamento), `ui`. Serve à medição (um grupo
 * por trecho seguido do mesmo rótulo) e ao desempate entre estágios sem relação; a ordem do quadro sai do que cada
 * estágio lê e escreve.
 */
export type Phase = 'physics' | 'transform' | 'shadow' | 'forward' | 'post' | 'ui';

/** Os rótulos de fase, na ordem em que desempatam estágios sem relação. */
export const PHASE_ORDER: readonly Phase[] = Object.freeze([
    'physics',
    'transform',
    'shadow',
    'forward',
    'post',
    'ui',
]);
