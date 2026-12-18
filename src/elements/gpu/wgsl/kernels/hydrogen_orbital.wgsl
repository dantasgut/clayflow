// As funções de onda do átomo de hidrogênio (spec 047, T101): ψ_nlm = R_nl(r)·Y_lm no ponto `x` a partir do núcleo —
// a parte real e a imaginária. A radial pelos polinômios de Laguerre associados e a angular pelos de Legendre
// associados, as duas por recorrência (n até `HYDROGEN_MAX_N`); o fator e^(i·m·φ)·senᵐθ sai de ((x + i·y)/r)ᵐ, sem
// ângulos. A constante de normalização vem pronta (`hydrogenNorm`, na CPU: os fatoriais). Com `real`, o orbital real: a
// combinação em cosseno para m > 0, em seno para m < 0.
// Requer: HYDROGEN_MAX_N.

/** O polinômio de Laguerre associado L_k^α(x). */
fn hydrogen_laguerre(k: u32, alpha: f32, x: f32) -> f32 {
    var previous = 1.0;
    if (k == 0u) { return previous; }
    var current = 1.0 + alpha - x;
    for (var i = 1u; i < min(k, HYDROGEN_MAX_N); i++) {
        let f = f32(i);
        let next = ((2.0 * f + 1.0 + alpha - x) * current - (f + alpha) * previous) / (f + 1.0);
        previous = current;
        current = next;
    }
    return current;
}

/** P_l^m(c)/senᵐθ para m ≥ 0, com a fase de Condon–Shortley. */
fn hydrogen_legendre(l: u32, m: u32, c: f32) -> f32 {
    var pmm = 1.0;
    for (var i = 1u; i <= min(m, HYDROGEN_MAX_N); i++) { pmm *= -(2.0 * f32(i) - 1.0); }
    if (l == m) { return pmm; }
    var previous = pmm;
    var current = c * (2.0 * f32(m) + 1.0) * pmm;
    for (var i = m + 2u; i <= min(l, HYDROGEN_MAX_N); i++) {
        let f = f32(i);
        let next = (c * (2.0 * f - 1.0) * current - (f + f32(m) - 1.0) * previous) / (f - f32(m));
        previous = current;
        current = next;
    }
    return current;
}

/**
 * ψ_nlm em `x`: (real, imaginária). `norm` é a normalização de (n, l, |m|) com o raio de Bohr `bohr`; `real` ≠ 0 dá o
 * orbital real.
 */
fn hydrogen_psi(x: vec3f, n: u32, l: u32, m: i32, norm: f32, bohr: f32, real: u32) -> vec2f {
    let k = u32(abs(m));
    let r = length(x);
    let rho = 2.0 * r / (f32(n) * bohr);
    let radial = exp(-0.5 * rho) * pow(rho, f32(l)) * hydrogen_laguerre(n - l - 1u, f32(2u * l + 1u), rho);
    // ((x + i·y)/r)^k = sen^k θ · e^(i·k·φ); no núcleo, o limite: 1 para k = 0, zero para os outros.
    var turn = vec2f(1.0, 0.0);
    let unit = select(vec2f(0.0), x.xy / r, r > 0.0);
    for (var i = 0u; i < min(k, HYDROGEN_MAX_N); i++) {
        turn = vec2f(turn.x * unit.x - turn.y * unit.y, turn.x * unit.y + turn.y * unit.x);
    }
    let cosine = select(1.0, x.z / r, r > 0.0);
    // `pow(0, 0)` não é definido em todo backend: o termo ρ^l com l = 0 vale 1.
    let amplitude = norm * select(radial, exp(-0.5 * rho) * hydrogen_laguerre(n - 1u, 1.0, rho), l == 0u)
        * hydrogen_legendre(l, k, cosine);
    let sign = select(-1.0, 1.0, (k & 1u) == 0u);
    if (real != 0u) {
        if (m == 0) { return vec2f(amplitude * turn.x, 0.0); }
        return vec2f(sqrt(2.0) * sign * amplitude * select(turn.y, turn.x, m > 0), 0.0);
    }
    // Y_l^(−m) = (−1)^m · conj(Y_l^m).
    if (m < 0) { return vec2f(sign * amplitude * turn.x, -sign * amplitude * turn.y); }
    return amplitude * turn;
}
