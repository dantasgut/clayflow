// A regra única da luz direta num nó do caminho (spec 042, R5; só para testes e smokes): a luz de uma fonte que chega a
// um nó — um ponto opaco ou uma interface — é a soma de duas estimativas, pesadas para somar 1: a que amostra a fonte
// (um ponto dela, com o raio de sombra) e a do ramo seguido que a atinge (o raio refletido ou refratado que vê a fonte).
// Os pesos são os da amostragem por importância múltipla com a heurística do balanço (Veach e Guibas, 1995), na forma
// sem sorteio: cada estratégia entra pela densidade típica dela — a da fonte é uniforme no ângulo sólido que a fonte
// ocupa, 1 / Ω_fonte; a do ramo é a do lobo, 1 / Ω_lobo —, de modo que
//   peso da fonte = Ω_lobo / (Ω_lobo + Ω_fonte)      peso do ramo = Ω_fonte / (Ω_lobo + Ω_fonte).
// Lobo mais largo que a fonte (o difuso, o vidro fosco diante de uma lâmpada pequena): vale a amostragem da fonte.
// Lobo mais estreito que a fonte (o espelho, a faceta lisa diante de um painel): vale o ramo, que não depende de
// sorteio. O lobo delta (Ω_lobo = 0) é todo do ramo; a fonte sem tamanho (Ω_fonte = 0) é toda da amostragem.
// O espelho WGSL é `lighting/light_direct.wgsl`.

/**
 * O ângulo sólido (sr) do lobo especular GGX de rugosidade α (`alphaX`, `alphaY`: ao longo da tangente e da
 * bitangente) refletido para quem vê com o cosseno `nv` contra a normal do lobo: o inverso do pico da densidade das
 * direções refletidas, D(n) / (4 · n·v) = 1 / (4π · αx · αy · n·v) — isto é, 4π · αx · αy · n·v, limitado ao hemisfério.
 */
export function lobeSolidAngle(alphaX: number, alphaY: number, nv: number): number {
    const omega = 4 * Math.PI * Math.max(alphaX, 0) * Math.max(alphaY, 0) * Math.max(nv, 0);
    return Math.min(omega, 2 * Math.PI);
}

/** O ângulo sólido do lobo difuso (o cosseno no hemisfério): π, o inverso do pico da densidade cos θ / π. */
export const DIFFUSE_SOLID_ANGLE = Math.PI;

/** Os dois pesos da luz de uma fonte num nó: o da amostragem da fonte e o do ramo que a atinge. Somam 1. */
export interface DirectWeights {
    readonly source: number;
    readonly branch: number;
}

/**
 * Os pesos para a fonte que ocupa `sourceSolidAngle` (sr) vista do nó, com o lobo de `lobeSolidAngle` (sr). Os dois
 * zero (o lobo delta diante de uma fonte sem tamanho): nenhuma estratégia a acha — a fonte pontual não tem imagem num
 * espelho —, e o peso fica com a amostragem, cuja resposta ali é zero.
 */
export function directWeights(sourceSolidAngle: number, lobeSolidAngleSr: number): DirectWeights {
    const source = Math.max(sourceSolidAngle, 0);
    const lobe = Math.max(lobeSolidAngleSr, 0);
    const total = source + lobe;
    if (!(total > 0)) return { source: 1, branch: 0 };
    return { source: lobe / total, branch: source / total };
}
