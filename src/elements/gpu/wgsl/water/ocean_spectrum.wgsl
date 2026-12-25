// O espectro do mar (spec 050, fase D): a energia das ondas de vento por número de onda — o JONSWAP com o fator de
// profundidade (TMA) e o espalhamento em direção de Hasselmann, como em Horvath, "Empirical directional wave spectra
// for computer graphics" (2015) — e a relação de dispersão com profundidade finita. As mesmas contas da referência em
// precisão dupla (`water/reference/spectrum.ts`).
// Requer: ocean (os parâmetros), constants (PI, TAU).

const OCEAN_G: f32 = 9.80665;

// ω(k) = √(g k tanh(k h)).
fn ocean_dispersion(k: f32, depth: f32) -> f32 {
    return sqrt(OCEAN_G * k * tanh(min(k * depth, 20.0)));
}

// dω/dk.
fn ocean_dispersion_derivative(k: f32, depth: f32) -> f32 {
    let kh = min(k * depth, 20.0);
    let th = tanh(kh);
    return OCEAN_G * (th + kh * (1.0 - th * th)) / (2.0 * ocean_dispersion(k, depth));
}

// A frequência de pico: 22 (g² / (U F))^(1/3).
fn ocean_peak() -> f32 {
    return 22.0 * pow(OCEAN_G * OCEAN_G / (ocean.wind * ocean.fetch), 1.0 / 3.0);
}

// A constante de equilíbrio do espectro (a de Phillips), pela pista: 0,076 (U² / (F g))^0,22.
fn ocean_alpha() -> f32 {
    return 0.076 * pow(ocean.wind * ocean.wind / (ocean.fetch * OCEAN_G), 0.22);
}

// O número de onda em que as ondas de gravidade dão lugar às capilares (a velocidade de fase mínima): √(ρ g / σ).
const OCEAN_CAPILLARY: f32 = 363.0;

// A variância das inclinações (a soma dos dois eixos) das ondas de número de onda entre `lo` e `hi` (rad/m), ∫ k² S(k)
// dk. Acima do pico o espectro de vento em água funda é o de equilíbrio, S(k) = α / (2 k³): a integral é
// (α / 2) ln(hi / lo). Abaixo do pico as ondas são longas e quase não inclinam a superfície: a conta começa nele.
fn ocean_slope_variance(lo: f32, hi: f32) -> f32 {
    let wp = ocean_peak();
    let first = max(lo, wp * wp / OCEAN_G);
    let last = min(hi, OCEAN_CAPILLARY);
    if (last <= first) { return 0.0; }
    return 0.5 * ocean_alpha() * log(last / first);
}

// O JONSWAP com o fator de profundidade de Kitaigorodskii: S(ω), em m² s/rad.
fn ocean_tma(omega: f32) -> f32 {
    let wp = ocean_peak();
    let alpha = ocean_alpha();
    let sigma = select(0.09, 0.07, omega <= wp);
    let r = exp(-(omega - wp) * (omega - wp) / (2.0 * sigma * sigma * wp * wp));
    let jonswap = alpha * OCEAN_G * OCEAN_G / pow(omega, 5.0) * exp(-1.25 * pow(wp / omega, 4.0)) * pow(3.3, r);
    let wh = omega * sqrt(ocean.depth / OCEAN_G);
    var shallow = 1.0;
    if (wh <= 1.0) { shallow = 0.5 * wh * wh; } else if (wh < 2.0) { shallow = 1.0 - 0.5 * (2.0 - wh) * (2.0 - wh); }
    return jonswap * shallow;
}

// ln Γ(x) (Lanczos).
fn ocean_log_gamma(x: f32) -> f32 {
    let t = x + 5.5 - (x + 0.5) * log(x + 5.5);
    var sum = 1.000000000190015;
    sum += 76.18009172947146 / (x + 1.0);
    sum += -86.50532032941677 / (x + 2.0);
    sum += 24.01409824083091 / (x + 3.0);
    sum += -1.231739572450155 / (x + 4.0);
    sum += 0.001208650973866179 / (x + 5.0);
    sum += -0.000005395239384953 / (x + 6.0);
    return -t + log(2.5066282746310005 * sum / x);
}

// O espalhamento em direção: cos^(2s)(θ/2), normalizado (a integral em θ é 1); θ medido da direção do vento.
fn ocean_spreading(omega: f32, theta: f32) -> f32 {
    let wp = ocean_peak();
    let ratio = omega / wp;
    var s = 6.97 * pow(ratio, 4.06);
    if (ratio > 1.05) { s = 9.77 * pow(ratio, -2.33 - 1.45 * (ocean.wind * wp / OCEAN_G - 1.17)); }
    let norm = exp((2.0 * s - 1.0) * 0.6931471805599453 + 2.0 * ocean_log_gamma(s + 1.0) - ocean_log_gamma(2.0 * s + 1.0) - log(PI));
    return norm * pow(abs(cos(0.5 * theta)), 2.0 * s);
}

// A densidade de energia no plano dos números de onda, S(kx, kz) (m⁴).
fn ocean_energy(k: vec2f) -> f32 {
    let len = length(k);
    if (len < 1e-6) { return 0.0; }
    let omega = ocean_dispersion(len, ocean.depth);
    let wind = atan2(ocean.direction.y, ocean.direction.x);
    let turn = atan2(k.y, k.x) - wind;
    let theta = atan2(sin(turn), cos(turn));
    return ocean_tma(omega) * ocean_spreading(omega, theta) * ocean_dispersion_derivative(len, ocean.depth) / len;
}
