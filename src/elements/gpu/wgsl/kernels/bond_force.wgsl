// As ligações de distância como força (spec 047, T089): o potencial harmônico ½·k·(d − d₀)², uma invocação por
// ligação, com a força somada nas duas partículas e metade da energia em cada. A ligação rígida (`PAIR_BOND_RIGID`) é
// da restrição; a ligação com partícula morta não age (T092).
// Requer: WORKGROUP_SIZE, pool_live, pair_particles, pair_bonds, pair_bond_live, pair_alive, pair_min_image,
// pair_push, PAIR_BOND_RIGID.

@compute @workgroup_size(WORKGROUP_SIZE)
fn bond_force_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let c = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (c >= arrayLength(&pair_bonds) || !pool_live(pair_bond_live[c >> 5u], c)) { return; }
    let bond = pair_bonds[c];
    if ((bond.flags & PAIR_BOND_RIGID) != 0u) { return; }
    if (!pair_alive(bond.i) || !pair_alive(bond.j)) { return; }
    let r = pair_min_image(pair_particles[bond.i].pos.xyz - pair_particles[bond.j].pos.xyz);
    let d = length(r);
    if (d <= 0.0) { return; }
    let stretch = d - bond.rest;
    let force = (-bond.stiffness * stretch / d) * r;
    let energy = 0.25 * bond.stiffness * stretch * stretch;
    pair_push(bond.i, force, energy);
    pair_push(bond.j, -force, energy);
}
