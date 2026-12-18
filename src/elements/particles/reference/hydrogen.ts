// Referência em CPU, em 64 bits, das funções de onda do átomo de hidrogênio (spec 047, T101; o programa
// `hydrogen_orbital.wgsl`), na mesma representação: ψ_nlm = R_nl(r) · Y_lm, com a parte radial pelos polinômios de
// Laguerre associados e a angular pelos de Legendre associados, as duas por recorrência; o fator e^(i·m·φ)·senᵐθ sai
// de ((x + i·y)/r)ᵐ, sem ângulos. Unidades: o raio de Bohr `bohr` (o comprimento) e a energia de Hartree.

/** O maior número quântico principal (o orçamento das recorrências, o mesmo do programa). */
export const HYDROGEN_MAX_N = 8;

function factorial(k: number): number {
    let f = 1;
    for (let i = 2; i <= k; i++) f *= i;
    return f;
}

/** Confere (n, l, m): 1 ≤ n ≤ `HYDROGEN_MAX_N`, 0 ≤ l < n, |m| ≤ l. */
export function hydrogenCheck(n: number, l: number, m: number): void {
    if (!(Number.isInteger(n) && n >= 1 && n <= HYDROGEN_MAX_N))
        throw new RangeError(`hidrogênio: n ${n} deve ser um inteiro de 1 a ${HYDROGEN_MAX_N}.`);
    if (!(Number.isInteger(l) && l >= 0 && l < n))
        throw new RangeError(`hidrogênio: l ${l} deve ser um inteiro de 0 a n − 1.`);
    if (!(Number.isInteger(m) && Math.abs(m) <= l))
        throw new RangeError(`hidrogênio: m ${m} deve ser um inteiro de −l a l.`);
}

/**
 * A constante de normalização de ψ_nlm com o raio de Bohr `bohr`: a radial,
 * √((2/(n·a))³·(n − l − 1)!/(2n·(n + l)!)), vezes a angular, √((2l + 1)/(4π)·(l − |m|)!/(l + |m|)!).
 */
export function hydrogenNorm(n: number, l: number, m: number, bohr = 1): number {
    const k = Math.abs(m);
    const radial = Math.sqrt(
        ((2 / (n * bohr)) ** 3 * factorial(n - l - 1)) / (2 * n * factorial(n + l)),
    );
    const angular = Math.sqrt(
        (((2 * l + 1) / (4 * Math.PI)) * factorial(l - k)) / factorial(l + k),
    );
    return radial * angular;
}

/** A energia do nível n, em Hartree: −1/(2n²). */
export function hydrogenEnergy(n: number): number {
    return -1 / (2 * n * n);
}

/** O polinômio de Laguerre associado L_k^α(x), por recorrência. */
export function laguerre(k: number, alpha: number, x: number): number {
    let previous = 1;
    if (k === 0) return previous;
    let current = 1 + alpha - x;
    for (let i = 1; i < k; i++) {
        const next = ((2 * i + 1 + alpha - x) * current - (i + alpha) * previous) / (i + 1);
        previous = current;
        current = next;
    }
    return current;
}

/**
 * O polinômio de Legendre associado sem o fator senᵐθ: P_l^m(c)/senᵐθ para m ≥ 0, com a fase de Condon–Shortley, por
 * recorrência em l.
 */
export function legendreOverSine(l: number, m: number, c: number): number {
    let pmm = 1;
    for (let i = 1; i <= m; i++) pmm *= -(2 * i - 1);
    if (l === m) return pmm;
    let previous = pmm;
    let current = c * (2 * m + 1) * pmm;
    for (let i = m + 2; i <= l; i++) {
        const next = (c * (2 * i - 1) * current - (i + m - 1) * previous) / (i - m);
        previous = current;
        current = next;
    }
    return current;
}

/**
 * ψ_nlm no ponto `x` (a partir do núcleo): a parte real e a imaginária. Com `real`, o orbital real — para m > 0 a
 * combinação em cosseno (√2·(−1)ᵐ·Re), para m < 0 a em seno (√2·(−1)ᵐ·Im com |m|) —, e a parte imaginária zero.
 */
export function hydrogenPsi(
    n: number,
    l: number,
    m: number,
    x: readonly number[],
    bohr = 1,
    real = false,
): [number, number] {
    const k = Math.abs(m);
    const r = Math.hypot(x[0]!, x[1]!, x[2]!);
    const rho = (2 * r) / (n * bohr);
    const radial = Math.exp(-rho / 2) * rho ** l * laguerre(n - l - 1, 2 * l + 1, rho);
    // ((x + i·y)/r)^k = sen^k θ · e^(i·k·φ); no núcleo, o limite: 1 para k = 0, zero para os outros.
    let re = 1;
    let im = 0;
    if (k > 0) {
        const ux = r > 0 ? x[0]! / r : 0;
        const uy = r > 0 ? x[1]! / r : 0;
        for (let i = 0; i < k; i++) [re, im] = [re * ux - im * uy, re * uy + im * ux];
    }
    const cosine = r > 0 ? x[2]! / r : 1;
    const amplitude = hydrogenNorm(n, l, m, bohr) * radial * legendreOverSine(l, k, cosine);
    if (real) {
        if (m === 0) return [amplitude * re, 0];
        const sign = k % 2 === 0 ? 1 : -1;
        return [Math.SQRT2 * sign * amplitude * (m > 0 ? re : im), 0];
    }
    // Y_l^(−m) = (−1)^m · conj(Y_l^m).
    if (m < 0) {
        const sign = k % 2 === 0 ? 1 : -1;
        return [sign * amplitude * re, -sign * amplitude * im];
    }
    return [amplitude * re, amplitude * im];
}

/** A densidade radial P(r) = r²·R_nl(r)² (∫ P dr = 1), a de todos os m do mesmo (n, l). */
export function hydrogenRadialDensity(n: number, l: number, r: number, bohr = 1): number {
    const rho = (2 * r) / (n * bohr);
    const norm = Math.sqrt(
        ((2 / (n * bohr)) ** 3 * factorial(n - l - 1)) / (2 * n * factorial(n + l)),
    );
    const radial = norm * Math.exp(-rho / 2) * rho ** l * laguerre(n - l - 1, 2 * l + 1, rho);
    return r * r * radial * radial;
}

/** O raio médio ⟨r⟩ = (a/2)·(3n² − l·(l + 1)). */
export function hydrogenMeanRadius(n: number, l: number, bohr = 1): number {
    return (bohr / 2) * (3 * n * n - l * (l + 1));
}
