// As ligações de torção como força (spec 047, T089): o potencial periódico k·(1 + cos(n·φ − φ₀)) no ângulo entre os
// planos `i–j–k` e `j–k–l`, uma invocação por ligação, com um quarto da energia em cada partícula. A ligação com
// partícula morta não age (T092).
// Requer: WORKGROUP_SIZE, pool_live, pair_particles, pair_torsions, pair_torsion_live, pair_alive, pair_min_image,
// pair_push.

@compute @workgroup_size(WORKGROUP_SIZE)
fn torsion_force_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let c = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (c >= arrayLength(&pair_torsions) || !pool_live(pair_torsion_live[c >> 5u], c)) { return; }
    let t = pair_torsions[c];
    if (!pair_alive(t.i) || !pair_alive(t.j) || !pair_alive(t.k) || !pair_alive(t.l)) { return; }
    let b1 = pair_min_image(pair_particles[t.j].pos.xyz - pair_particles[t.i].pos.xyz);
    let b2 = pair_min_image(pair_particles[t.k].pos.xyz - pair_particles[t.j].pos.xyz);
    let b3 = pair_min_image(pair_particles[t.l].pos.xyz - pair_particles[t.k].pos.xyz);
    let n1 = cross(b1, b2);
    let n2 = cross(b2, b3);
    let l2 = length(b2);
    if (l2 <= 0.0) { return; }
    let phi = atan2(l2 * dot(b1, n2), dot(n1, n2));
    // dE/dφ; a força é −dE/dφ · ∂φ/∂r. As normais perto de zero (três em linha): a força fica limitada.
    let slope = -t.stiffness * t.multiplicity * sin(t.multiplicity * phi - t.phase);
    let di = (-l2 / max(dot(n1, n1), 1e-12)) * n1;
    let dl = (l2 / max(dot(n2, n2), 1e-12)) * n2;
    let p = dot(b1, b2) / (l2 * l2);
    let q = dot(b3, b2) / (l2 * l2);
    let dj = -(1.0 + p) * di + q * dl;
    let dk = -(1.0 + q) * dl + p * di;
    let energy = 0.25 * t.stiffness * (1.0 + cos(t.multiplicity * phi - t.phase));
    pair_push(t.i, -slope * di, energy);
    pair_push(t.j, -slope * dj, energy);
    pair_push(t.k, -slope * dk, energy);
    pair_push(t.l, -slope * dl, energy);
}
