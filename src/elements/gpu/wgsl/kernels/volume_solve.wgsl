// O volume de um tetraedro no XPBD (spec 045, T073): C = V − V₀, V = (b − a)·((c − a) × (d − a)) / 6, com o
// multiplicador acumulado no substep. Os tetraedros de um corpo vêm coloridos da criação e são resolvidos pelo grupo de
// trabalho do corpo junto das arestas (`distance_solve.wgsl`). Gradiente: ∇b V = (c − a) × (d − a) / 6,
// ∇c V = (d − a) × (b − a) / 6, ∇d V = (b − a) × (c − a) / 6, ∇a V = −(∇b + ∇c + ∇d).

/** Resolve o volume `vi` (entre partículas vivas). */
fn volume_solve_one(vi: u32, dt2: f32) {
    let t = volumes[vi];
    if (!pool_live(live[t.a >> 5u], t.a) || !pool_live(live[t.b >> 5u], t.b)
        || !pool_live(live[t.c >> 5u], t.c) || !pool_live(live[t.d >> 5u], t.d)) { return; }
    let xa = particles[t.a].pred.xyz;
    let xb = particles[t.b].pred.xyz;
    let xc = particles[t.c].pred.xyz;
    let xd = particles[t.d].pred.xyz;
    let ab = xb - xa;
    let ac = xc - xa;
    let ad = xd - xa;
    let C = dot(ab, cross(ac, ad)) / 6.0 - t.rest_volume;
    let gb = cross(ac, ad) / 6.0;
    let gc = cross(ad, ab) / 6.0;
    let gd = cross(ab, ac) / 6.0;
    let ga = -(gb + gc + gd);
    let wa = particles[t.a].pos.w;
    let wb = particles[t.b].pos.w;
    let wc = particles[t.c].pos.w;
    let wd = particles[t.d].pos.w;
    let w_sum = wa * dot(ga, ga) + wb * dot(gb, gb) + wc * dot(gc, gc) + wd * dot(gd, gd);
    let dLambda = xpbd_delta_lambda_acc(C, t.lambda, w_sum, t.compliance / dt2);
    volumes[vi].lambda = t.lambda + dLambda;
    particles[t.a].pred = vec4f(xa + wa * dLambda * ga, particles[t.a].pred.w);
    particles[t.b].pred = vec4f(xb + wb * dLambda * gb, particles[t.b].pred.w);
    particles[t.c].pred = vec4f(xc + wc * dLambda * gc, particles[t.c].pred.w);
    particles[t.d].pred = vec4f(xd + wd * dLambda * gd, particles[t.d].pred.w);
}
