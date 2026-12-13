// Spec 045 — referência f64 do quique (T039): um corpo solto do repouso cai `height` metros até o chão parado, sai com a
// velocidade de chegada vezes a restituição e sobe até parar. Com o amortecimento linear do material (`damping`, 1/s,
// o que os solvers aplicam como fator exp(−c·dt) por passo), a queda e a subida são as do arrasto linear, integradas na
// forma fechada: na queda, v(t) = −(g/c)(1 − e^(−ct)) e a distância (g/c)t − (g/c²)(1 − e^(−ct)); na subida a partir
// de v₀, a altura máxima v₀/c − (g/c²)·ln(1 + c·v₀/g). Sem amortecimento, a subida é e²·height.

/** A velocidade de chegada ao chão (m/s, positiva) depois de cair `height` metros do repouso, com o arrasto `damping`. */
export function impactSpeed(height: number, damping = 0, gravity = 9.81): number {
    if (!(height > 0)) return 0;
    if (damping <= 0) return Math.sqrt(2 * gravity * height);
    const c = damping;
    // (g/c)t − (g/c²)(1 − e^(−ct)), pela série quando ct é pequeno (a conta fechada cancela).
    const fallen = (t: number): number => {
        const u = c * t;
        if (u < 1e-2) return gravity * t * t * (0.5 - u / 6 + (u * u) / 24 - (u * u * u) / 120);
        return (gravity / c) * t - (gravity / (c * c)) * (1 - Math.exp(-u));
    };
    // O tempo da queda pela bisseção (a distância cresce com t).
    let lo = 0;
    let hi = Math.sqrt((2 * height) / gravity) * 4 + 1;
    for (let k = 0; k < 200; k++) {
        const mid = 0.5 * (lo + hi);
        if (fallen(mid) < height) lo = mid;
        else hi = mid;
    }
    const t = 0.5 * (lo + hi);
    return (gravity / c) * -Math.expm1(-c * t);
}

/** A altura que um corpo lançado para cima a `speed` (m/s) alcança, com o arrasto `damping`. */
export function riseHeight(speed: number, damping = 0, gravity = 9.81): number {
    if (!(speed > 0)) return 0;
    if (damping <= 0) return (speed * speed) / (2 * gravity);
    const c = damping;
    // (g/c²)(x − ln(1 + x)) com x = c·v₀/g, pela série quando x é pequeno.
    const x = (c * speed) / gravity;
    if (x < 1e-2)
        return ((speed * speed) / gravity) * (0.5 - x / 3 + (x * x) / 4 - (x * x * x) / 5);
    return (gravity / (c * c)) * (x - Math.log1p(x));
}

/** A altura do primeiro quique: solto de `height` metros acima do chão, com a restituição e o arrasto dados. */
export function bounceHeight(
    height: number,
    restitution: number,
    damping = 0,
    gravity = 9.81,
): number {
    return riseHeight(restitution * impactSpeed(height, damping, gravity), damping, gravity);
}
