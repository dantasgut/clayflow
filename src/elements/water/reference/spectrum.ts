// Referência em precisão dupla do espectro do mar (spec 050, fase D): o espectro de vento (JONSWAP), o fator de
// profundidade (TMA, Kitaigorodskii), o espalhamento em direção e a relação de dispersão com profundidade finita, como
// em Horvath, "Empirical directional wave spectra for computer graphics" (DigiPro 2015). Os kernels da GPU seguem
// estas contas; os testes conferem a altura significativa e o período de pico contra as leis de pista do JONSWAP.

import { GRAVITY } from './shallowWater';

/** Um mar de vento: o vento a 10 m (m/s), a pista (m) e a profundidade (m). */
export interface SeaState {
    readonly wind: number;
    readonly fetch: number;
    readonly depth: number;
}

/** A frequência angular de pico (rad/s) do JONSWAP: 22 (g² / (U F))^(1/3). */
export function peakFrequency(sea: SeaState): number {
    return 22 * Math.cbrt((GRAVITY * GRAVITY) / (sea.wind * sea.fetch));
}

/** O espectro de frequência do JONSWAP S(ω) (m² s/rad), com γ = 3,3. */
export function jonswap(sea: SeaState, omega: number): number {
    if (omega <= 0) return 0;
    const wp = peakFrequency(sea);
    const alpha = 0.076 * Math.pow((sea.wind * sea.wind) / (sea.fetch * GRAVITY), 0.22);
    const sigma = omega <= wp ? 0.07 : 0.09;
    const r = Math.exp(-((omega - wp) ** 2) / (2 * sigma * sigma * wp * wp));
    return (
        ((alpha * GRAVITY * GRAVITY) / omega ** 5)
        * Math.exp(-1.25 * (wp / omega) ** 4)
        * Math.pow(3.3, r)
    );
}

/** O fator de profundidade de Kitaigorodskii (a aproximação de Thompson & Vincent): 0 a 1. */
export function depthFactor(omega: number, depth: number): number {
    const wh = omega * Math.sqrt(depth / GRAVITY);
    if (wh <= 1) return 0.5 * wh * wh;
    if (wh < 2) return 1 - 0.5 * (2 - wh) ** 2;
    return 1;
}

/** O espectro TMA: o JONSWAP com o fator de profundidade. */
export function tma(sea: SeaState, omega: number): number {
    return jonswap(sea, omega) * depthFactor(omega, sea.depth);
}

/** A relação de dispersão: ω(k) = √(g k tanh(k h)). */
export function dispersion(k: number, depth: number): number {
    return Math.sqrt(GRAVITY * k * Math.tanh(Math.min(k * depth, 40)));
}

/** dω/dk da relação de dispersão. */
export function dispersionDerivative(k: number, depth: number): number {
    const kh = Math.min(k * depth, 40);
    const th = Math.tanh(kh);
    const sech2 = 1 - th * th;
    return (GRAVITY * (th + kh * sech2)) / (2 * dispersion(k, depth));
}

/** O número de onda de frequência `omega` na profundidade `depth` (a inversa da dispersão, por Newton). */
export function waveNumber(omega: number, depth: number): number {
    let k = (omega * omega) / GRAVITY;
    for (let i = 0; i < 40; i++) {
        const f = dispersion(k, depth) - omega;
        k = Math.max(1e-9, k - f / dispersionDerivative(k, depth));
    }
    return k;
}

/** A velocidade de fase (m/s) de uma onda de número `k`. */
export function phaseSpeed(k: number, depth: number): number {
    return dispersion(k, depth) / k;
}

/** O expoente do espalhamento de Hasselmann et al. (1980) na frequência `omega`. */
function spreadExponent(sea: SeaState, omega: number): number {
    const wp = peakFrequency(sea);
    const ratio = omega / wp;
    if (ratio <= 1.05) return 6.97 * Math.pow(ratio, 4.06);
    const mu = -2.33 - 1.45 * ((sea.wind * wp) / GRAVITY - 1.17);
    return 9.77 * Math.pow(ratio, mu);
}

/** ln Γ(x) (Lanczos). */
function logGamma(x: number): number {
    const c = [
        76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
        0.1208650973866179e-2, -0.5395239384953e-5,
    ];
    let y = x;
    const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
    let sum = 1.000000000190015;
    for (const v of c) sum += v / ++y;
    return -t + Math.log((2.5066282746310005 * sum) / x);
}

/**
 * O espalhamento em direção D(ω, θ), com θ medido da direção do vento: cos^(2s)(θ/2) normalizado (a integral em θ é
 * 1).
 */
export function spreading(sea: SeaState, omega: number, theta: number): number {
    const s = spreadExponent(sea, omega);
    const norm = Math.exp(
        (2 * s - 1) * Math.LN2 + 2 * logGamma(s + 1) - logGamma(2 * s + 1) - Math.log(Math.PI),
    );
    return norm * Math.pow(Math.abs(Math.cos(theta / 2)), 2 * s);
}

/**
 * A densidade de energia no plano dos números de onda S(kx, kz) (m⁴): o espectro de frequência com o espalhamento,
 * levado de (ω, θ) a (kx, kz) — S(ω, θ) (dω/dk) / k. `direction` é a direção para onde o vento sopra (rad).
 */
export function waveSpectrum(sea: SeaState, kx: number, kz: number, direction = 0): number {
    const k = Math.hypot(kx, kz);
    if (k < 1e-9) return 0;
    const omega = dispersion(k, sea.depth);
    let theta = Math.atan2(kz, kx) - direction;
    theta = Math.atan2(Math.sin(theta), Math.cos(theta));
    return (
        (tma(sea, omega) * spreading(sea, omega, theta) * dispersionDerivative(k, sea.depth)) / k
    );
}

/** A variância da superfície m₀ (m²): a integral do espectro de frequência. */
export function variance(sea: SeaState, steps = 20000): number {
    const wp = peakFrequency(sea);
    const [lo, hi] = [0.2 * wp, 30 * wp];
    const dw = (hi - lo) / steps;
    let sum = 0;
    for (let i = 0; i < steps; i++) sum += tma(sea, lo + (i + 0.5) * dw) * dw;
    return sum;
}

/** A altura significativa (m): 4 √m₀. */
export function significantHeight(sea: SeaState): number {
    return 4 * Math.sqrt(variance(sea));
}

/** O período de pico (s). */
export function peakPeriod(sea: SeaState): number {
    return (2 * Math.PI) / peakFrequency(sea);
}

/**
 * A variância das inclinações (a soma dos dois eixos) das ondas de número de onda entre `lo` e `hi` (rad/m): ∫ k² S(k)
 * dk, pela regra do ponto médio em ln k (S(k) dk = S(ω) dω).
 */
export function slopeVariance(sea: SeaState, lo: number, hi: number, steps = 4000): number {
    const [a, b] = [Math.log(lo), Math.log(hi)];
    const dl = (b - a) / steps;
    let sum = 0;
    for (let i = 0; i < steps; i++) {
        const k = Math.exp(a + (i + 0.5) * dl);
        const omega = dispersion(k, sea.depth);
        sum += k * k * tma(sea, omega) * dispersionDerivative(k, sea.depth) * k * dl;
    }
    return sum;
}

/** A forma fechada do espectro de equilíbrio acima do pico (como `ocean_slope_variance`): (α / 2) ln(hi / lo). */
export function equilibriumSlopeVariance(sea: SeaState, lo: number, hi: number): number {
    const alpha = 0.076 * ((sea.wind * sea.wind) / (sea.fetch * GRAVITY)) ** 0.22;
    const peak = peakFrequency(sea) ** 2 / GRAVITY;
    const from = Math.max(lo, peak);
    return hi <= from ? 0 : 0.5 * alpha * Math.log(hi / from);
}
