// A flexão entre triângulos vizinhos (spec 045, T071): o ângulo diedro com sinal da dobradiça, C = θ − θ₀ (XPBD, com o
// multiplicador acumulado no substep). As dobradiças de um corpo vêm coloridas da criação e são resolvidas pelo grupo de
// trabalho do corpo junto das arestas (`distance_solve.wgsl`), uma cor depois da outra.
// O gradiente do ângulo (Bridson, Marino e Fedkiw 2003, "Simulation of clothing with folds and wrinkles"): com a aresta
// e = d − c e as normais sem normalizar n₁ = (c − a) × (d − a), n₂ = (d − b) × (c − b),
//   ∇a θ = −|e| n₁/|n₁|², ∇b θ = −|e| n₂/|n₂|²,
//   ∇c θ = −((a − d)·e/|e|) n₁/|n₁|² − ((b − d)·e/|e|) n₂/|n₂|²,  ∇d θ = −(∇a θ + ∇b θ + ∇c θ).

/** Resolve a dobradiça `bi` (entre partículas vivas). */
fn bending_solve_one(bi: u32, dt2: f32) {
    let h = bends[bi];
    if (!pool_live(live[h.a >> 5u], h.a) || !pool_live(live[h.b >> 5u], h.b)
        || !pool_live(live[h.c >> 5u], h.c) || !pool_live(live[h.d >> 5u], h.d)) { return; }
    if (bond_broken(h.break_strain)) { return; }
    let xa = particles[h.a].pred.xyz;
    let xb = particles[h.b].pred.xyz;
    let xc = particles[h.c].pred.xyz;
    let xd = particles[h.d].pred.xyz;
    // A dobradiça cai quando um dos pares de nós dela estica além do limite (spec 045, T089).
    let torn = bond_over(xc, xd, h.rest_cd, h.break_strain) || bond_over(xa, xc, h.rest_ac, h.break_strain)
        || bond_over(xa, xd, h.rest_ad, h.break_strain) || bond_over(xb, xc, h.rest_bc, h.break_strain)
        || bond_over(xb, xd, h.rest_bd, h.break_strain);
    let e = xd - xc;
    let el = length(e);
    let n1 = cross(xc - xa, xd - xa);
    let n2 = cross(xd - xb, xc - xb);
    let q1 = dot(n1, n1);
    let q2 = dot(n2, n2);
    // Triângulo degenerado (área nula): sem normal, sem ângulo.
    if (el < 1e-8 || q1 < 1e-20 || q2 < 1e-20) { return; }
    let theta = atan2(dot(cross(n1, n2), e) / el, dot(n1, n2));
    // A diferença ao repouso no intervalo (−π, π]: a dobradiça que passa de π não salta para o outro lado.
    var C = theta - h.rest_angle;
    C = C - TAU * round(C / TAU);
    if (torn) {
        bends[bi].break_strain = BOND_BROKEN;
        bends[bi].released = select(0.0, 0.5 * C * C / h.compliance, h.compliance > 0.0);
        return;
    }
    let m1 = n1 / q1;
    let m2 = n2 / q2;
    let ga = -el * m1;
    let gb = -el * m2;
    let gc = -(dot(xa - xd, e) / el) * m1 - (dot(xb - xd, e) / el) * m2;
    let gd = -(ga + gb + gc);
    let wa = particles[h.a].pos.w;
    let wb = particles[h.b].pos.w;
    let wc = particles[h.c].pos.w;
    let wd = particles[h.d].pos.w;
    let w_sum = wa * dot(ga, ga) + wb * dot(gb, gb) + wc * dot(gc, gc) + wd * dot(gd, gd);
    let dLambda = xpbd_delta_lambda_acc(C, h.lambda, w_sum, h.compliance / dt2);
    bends[bi].lambda = h.lambda + dLambda;
    particles[h.a].pred = vec4f(xa + wa * dLambda * ga, particles[h.a].pred.w);
    particles[h.b].pred = vec4f(xb + wb * dLambda * gb, particles[h.b].pred.w);
    particles[h.c].pred = vec4f(xc + wc * dLambda * gc, particles[h.c].pred.w);
    particles[h.d].pred = vec4f(xd + wd * dLambda * gd, particles[h.d].pred.w);
}
