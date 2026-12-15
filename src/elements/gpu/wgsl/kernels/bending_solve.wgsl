// A flexão entre triângulos vizinhos (spec 045, T071): o ângulo diedro com sinal da dobradiça, C = θ − θ₀ (XPBD, com o
// multiplicador acumulado no substep). As dobradiças de um corpo vêm coloridas da criação e são resolvidas pelo grupo de
// trabalho do corpo junto das arestas (`distance_solve.wgsl`), uma cor depois da outra.
// O gradiente do ângulo (Bridson, Marino e Fedkiw 2003, "Simulation of clothing with folds and wrinkles"): com a aresta
// e = d − c e as normais sem normalizar n₁ = (c − a) × (d − a), n₂ = (d − b) × (c − b),
//   ∇a θ = −|e| n₁/|n₁|², ∇b θ = −|e| n₂/|n₂|²,
//   ∇c θ = −((a − d)·e/|e|) n₁/|n₁|² − ((b − d)·e/|e|) n₂/|n₂|²,  ∇d θ = −(∇a θ + ∇b θ + ∇c θ).

/**
 * A dobradiça `bi` no estado previsto: a violação C, os gradientes nos quatro nós (a, b, c, d) e se ela vale (os nós
 * vivos, não caída, triângulos não degenerados). `torn`: os pares de nós esticaram além da ruptura (spec 045, T089) —
 * quem a resolve a derruba.
 */
struct BendRow {
    ok: bool,
    torn: bool,
    c: f32,
    ga: vec3f,
    gb: vec3f,
    gc: vec3f,
    gd: vec3f,
}

fn bending_row(bi: u32) -> BendRow {
    var out: BendRow;
    out.ok = false;
    out.torn = false;
    let h = bends[bi];
    if (!pool_live(live[h.a >> 5u], h.a) || !pool_live(live[h.b >> 5u], h.b)
        || !pool_live(live[h.c >> 5u], h.c) || !pool_live(live[h.d >> 5u], h.d)) { return out; }
    if (bond_broken(h.break_strain)) { return out; }
    let xa = particles[h.a].pred.xyz;
    let xb = particles[h.b].pred.xyz;
    let xc = particles[h.c].pred.xyz;
    let xd = particles[h.d].pred.xyz;
    // A dobradiça cai quando um dos pares de nós dela estica além do limite (spec 045, T089).
    out.torn = bond_over(xc, xd, h.rest_cd, h.break_strain) || bond_over(xa, xc, h.rest_ac, h.break_strain)
        || bond_over(xa, xd, h.rest_ad, h.break_strain) || bond_over(xb, xc, h.rest_bc, h.break_strain)
        || bond_over(xb, xd, h.rest_bd, h.break_strain);
    let e = xd - xc;
    let el = length(e);
    let n1 = cross(xc - xa, xd - xa);
    let n2 = cross(xd - xb, xc - xb);
    let q1 = dot(n1, n1);
    let q2 = dot(n2, n2);
    // Triângulo degenerado (área nula): sem normal, sem ângulo.
    if (el < 1e-8 || q1 < 1e-20 || q2 < 1e-20) { return out; }
    let theta = atan2(dot(cross(n1, n2), e) / el, dot(n1, n2));
    // A diferença ao repouso no intervalo (−π, π]: a dobradiça que passa de π não salta para o outro lado.
    let C = theta - h.rest_angle;
    out.c = C - TAU * round(C / TAU);
    let m1 = n1 / q1;
    let m2 = n2 / q2;
    out.ga = -el * m1;
    out.gb = -el * m2;
    out.gc = -(dot(xa - xd, e) / el) * m1 - (dot(xb - xd, e) / el) * m2;
    out.gd = -(out.ga + out.gb + out.gc);
    out.ok = true;
    return out;
}

/** Derruba a dobradiça `bi` com a energia que ela guardava (a violação `c`). */
fn bending_tear(bi: u32, c: f32) {
    let h = bends[bi];
    bends[bi].break_strain = BOND_BROKEN;
    bends[bi].released = select(0.0, 0.5 * c * c / h.compliance, h.compliance > 0.0);
}

/** Resolve a dobradiça `bi` (entre partículas vivas). */
fn bending_solve_one(bi: u32, dt2: f32) {
    let row = bending_row(bi);
    if (!row.ok) { return; }
    if (row.torn) {
        bending_tear(bi, row.c);
        return;
    }
    let h = bends[bi];
    let wa = particles[h.a].pos.w;
    let wb = particles[h.b].pos.w;
    let wc = particles[h.c].pos.w;
    let wd = particles[h.d].pos.w;
    let w_sum = wa * dot(row.ga, row.ga) + wb * dot(row.gb, row.gb) + wc * dot(row.gc, row.gc)
        + wd * dot(row.gd, row.gd);
    let dLambda = xpbd_delta_lambda_acc(row.c, h.lambda, w_sum, h.compliance / dt2);
    bends[bi].lambda = h.lambda + dLambda;
    particles[h.a].pred = vec4f(particles[h.a].pred.xyz + wa * dLambda * row.ga, particles[h.a].pred.w);
    particles[h.b].pred = vec4f(particles[h.b].pred.xyz + wb * dLambda * row.gb, particles[h.b].pred.w);
    particles[h.c].pred = vec4f(particles[h.c].pred.xyz + wc * dLambda * row.gc, particles[h.c].pred.w);
    particles[h.d].pred = vec4f(particles[h.d].pred.xyz + wd * dLambda * row.gd, particles[h.d].pred.w);
}
