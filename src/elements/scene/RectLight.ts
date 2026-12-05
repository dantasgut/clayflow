import { AreaLight } from './AreaLight';
import type { LightValues } from './Light';

/** Valores de uma `RectLight`: os de uma luz, o tamanho do retângulo e o eixo da largura. */
export interface RectLightValues extends LightValues {
    /** Largura e altura do retângulo, em unidades do mundo. Padrão: 1 × 1. */
    readonly size?: readonly [number, number];
    /**
     * A direção da largura do retângulo (mundo); a parte perpendicular à direção da luz é a que vale. Padrão: o eixo
     * do mundo mais afastado da direção.
     */
    readonly right?: readonly [number, number, number];
}

/**
 * Luz de área retangular (spec 011, R19): um painel emissor — a janela, o painel de estúdio. É a `AreaLight` de forma
 * `'rect'` (spec 042): `position` é o centro, `direction` a normal do lado que emite (só ele emite), `size` a largura e
 * a altura, `right` a direção da largura; a `intensity` é a luminância do painel em candela por metro quadrado, vezes a
 * cor. No desenho, cada lobo do material é integrado sobre o retângulo, por pixel e sem sorteio: o realce é a imagem do
 * painel alargada pelo lobo — a mancha larga num verniz, a mancha esticada através da escova num metal escovado —, e o
 * difuso recebe a irradiância do painel inteiro. O resto (a sombra, os raios, `visible`) é o da `AreaLight`.
 */
export class RectLight extends AreaLight {
    constructor(values: RectLightValues = {}) {
        super({ ...values, shape: 'rect' });
    }
}
