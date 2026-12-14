// portado de legacy/elements/physics/gpu/wgsl/math/xpbd.wgsl.ts
// ── Núcleo XPBD ──────────────────────────────────────────────────────────────

// Calcula Δλ para uma constraint escalar XPBD.
//   C          — violação da constraint (ex: |Δp| - restLength)
//   w_sum      — soma das massas generalizadas (wi + wj)
//   alpha_tilde — compliance normalizado (c / dt²)
// Replica o núcleo de DistanceConstraintStage.solveOne() e SolveStage.solveContact().
fn xpbd_delta_lambda(C: f32, w_sum: f32, alpha_tilde: f32) -> f32 {
    return xpbd_delta_lambda_acc(C, 0.0, w_sum, alpha_tilde);
}

// O incremento do multiplicador com o acumulado `lambda` das iterações anteriores do substep (XPBD, Macklin et al.
// 2016, eq. 18): Δλ = (−C − α̃·λ) / (w + α̃). Com o acumulado, a iteração converge à solução do passo implícito com a
// complacência declarada; sem ele, cada iteração corrige de novo e a restrição fica mais rígida que a declarada.
fn xpbd_delta_lambda_acc(C: f32, lambda: f32, w_sum: f32, alpha_tilde: f32) -> f32 {
    let denom = w_sum + alpha_tilde;
    if (denom < 1e-12) { return 0.0; }
    return (-C - alpha_tilde * lambda) / denom;
}

// Aplica a correção de posição ao ponto p de uma partícula.
//   p           — posição prevista atual
//   w           — massa inversa da partícula
//   delta_lambda — multiplicador de Lagrange calculado por xpbd_delta_lambda
//   n           — direção da constraint (normalizada)
// Para constraint de distância: pi += -wi·Δλ·n̂, pj += +wj·Δλ·n̂
fn xpbd_position_correction(p: vec3f, w: f32, delta_lambda: f32, n: vec3f) -> vec3f {
    return p - w * delta_lambda * n;
}

