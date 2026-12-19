// A luz de um corpo quente (spec 047, R9 e R14): a radiância de corpo negro de Planck nos comprimentos de onda do
// vermelho, do verde e do azul (610, 550 e 465 nm), relativa à do verde a 1500 K — a cor vai do vermelho escuro (as
// brasas, ~900 K) ao laranja, ao amarelo e ao branco, e a intensidade sobe com a temperatura como a de Planck (a 2000 K,
// ~18 × a de 1500 K no verde). Abaixo de ~500 K não há luz visível (o expoente estoura para infinito: zero).
// Para quem dá a temperatura em kelvin: a névoa com temperatura por célula, as partículas que emitem luz.

/** A segunda constante da radiação, hc/k (m·K). */
const BLACKBODY_C2: f32 = 1.438777e-2;
/** Os comprimentos de onda dos três canais (m) e a temperatura de referência (K). */
const BLACKBODY_WAVELENGTHS: vec3f = vec3f(610e-9, 550e-9, 465e-9);
const BLACKBODY_REFERENCE: f32 = 1500.0;

/** A radiância (rgb) do corpo negro a `kelvin`, em unidades da do verde a 1500 K. */
fn blackbody_radiance(kelvin: f32) -> vec3f {
    if (!(kelvin > 300.0)) { return vec3f(0.0); }
    let lambda = BLACKBODY_WAVELENGTHS;
    // Planck: 1 / (λ⁵ (e^(c₂/λT) − 1)), com λ relativo ao do verde.
    let scale = pow(vec3f(lambda.g) / lambda, vec3f(5.0));
    let planck = scale / (exp(vec3f(BLACKBODY_C2) / (lambda * kelvin)) - vec3f(1.0));
    let reference = 1.0 / (exp(BLACKBODY_C2 / (lambda.g * BLACKBODY_REFERENCE)) - 1.0);
    return planck / reference;
}
