// As ligações rígidas das partículas de pares (spec 047, T090): a distância mantida como restrição, no molde do solver
// por corpo do XPBD (`distance_solve.wgsl`): um grupo de trabalho por faixa de ligações de um corpo (`PairBondRange`),
// as ligações ordenadas por cor (a coloração das restrições do motor, na mudança de topologia), uma cor depois da outra
// com uma barreira entre elas (Gauss-Seidel por cor), as iterações do domínio. A conta é a do SHAKE e do RATTLE
// (Ryckaert et al. 1977; Andersen 1983), que conserva a energia no Verlet de velocidade: a correção da posição vai na
// direção da ligação no começo do passo — a projeção do XPBD, na direção nova, faz trabalho (medido: a energia da
// cadeia derivava 20 % em 5 mil passos). Três despachos por passo:
//   - `bond_rigid_mark_main`, antes do avanço das posições: guarda a direção de cada ligação;
//   - `bond_rigid_positions_main`, depois do avanço: leva cada ligação ao comprimento dela ao longo da direção
//     guardada e dá à velocidade a correção da posição sobre o passo;
//   - `bond_rigid_velocities_main`, depois do segundo meio passo da velocidade: tira a velocidade relativa ao longo de
//     cada ligação (pela conta do XPBD, `xpbd_delta_lambda_acc` com complacência zero).
// Requer: WORKGROUP_SIZE, xpbd, color_pick, pool_live, pair, pair_particles, pair_bonds, pair_bond_live, pair_bond_ranges, pair_alive,
// pair_min_image, PAIR_BOND_RIGID.

/** O teto das cores das ligações de um corpo (a fila de cores do grupo). */
const PAIR_RIGID_COLORS: u32 = 16u;
const PAIR_RIGID_THREADS: u32 = 256u;
/** Teto das iterações e das rodadas de ligações por invocação (o orçamento dos laços). */
const PAIR_RIGID_ITERATIONS: u32 = 32u;
const PAIR_RIGID_ROUNDS: u32 = 4096u;

var<workgroup> pair_rigid_first: u32;
var<workgroup> pair_rigid_count: u32;
var<workgroup> pair_rigid_colors: u32;
/** O começo de cada cor nas ligações do corpo (ordenadas por cor); a última, o fim. */
var<workgroup> pair_rigid_start: array<u32, 17>;

/** A ligação `c` está em vigor (viva, rígida, entre partículas vivas)? */
fn pair_rigid_on(c: u32) -> bool {
    if (!pool_live(pair_bond_live[c >> 5u], c)) { return false; }
    let bond = pair_bonds[c];
    return (bond.flags & PAIR_BOND_RIGID) != 0u && pair_alive(bond.i) && pair_alive(bond.j);
}

/** Leva a ligação `c` ao comprimento dela; a correção da posição sobre o passo entra na velocidade. */
fn pair_rigid_position(c: u32) {
    if (!pair_rigid_on(c)) { return; }
    let bond = pair_bonds[c];
    let a = pair_particles[bond.i];
    let b = pair_particles[bond.j];
    let d = pair_min_image(a.pos.xyz - b.pos.xyz);
    let start = bond.start.xyz;
    let along = dot(d, start);
    // A ligação que virou mais de um quarto de volta no passo não tem solução nesta direção.
    if (along < 1e-12) { return; }
    let wa = 1.0 / a.vel.w;
    let wb = 1.0 / b.vel.w;
    // |d + g·(wa + wb)·s|² = d₀², linearizada em g (uma iteração do SHAKE).
    let push = ((bond.rest * bond.rest - dot(d, d)) / (2.0 * (wa + wb) * along)) * start;
    let dt = pair.box_size.w;
    pair_particles[bond.i].pos = vec4f(a.pos.xyz + wa * push, a.pos.w);
    pair_particles[bond.j].pos = vec4f(b.pos.xyz - wb * push, b.pos.w);
    pair_particles[bond.i].vel = vec4f(a.vel.xyz + wa * push / dt, a.vel.w);
    pair_particles[bond.j].vel = vec4f(b.vel.xyz - wb * push / dt, b.vel.w);
}

/** Tira a velocidade relativa das duas partículas ao longo da ligação `c`. */
fn pair_rigid_velocity(c: u32) {
    if (!pair_rigid_on(c)) { return; }
    let bond = pair_bonds[c];
    let a = pair_particles[bond.i];
    let b = pair_particles[bond.j];
    let d = pair_min_image(a.pos.xyz - b.pos.xyz);
    let dist = length(d);
    if (dist < 1e-12) { return; }
    let n = d / dist;
    let wa = 1.0 / a.vel.w;
    let wb = 1.0 / b.vel.w;
    let push = xpbd_delta_lambda_acc(dot(a.vel.xyz - b.vel.xyz, n), 0.0, wa + wb, 0.0) * n;
    pair_particles[bond.i].vel = vec4f(a.vel.xyz + wa * push, a.vel.w);
    pair_particles[bond.j].vel = vec4f(b.vel.xyz - wb * push, b.vel.w);
}

/** A faixa do grupo e o começo de cada cor (as ligações do corpo vêm ordenadas por cor). */
fn pair_rigid_setup(gid3: vec3u, nwg: vec3u, lid: u32) {
    let body = (gid3.x + gid3.y * nwg.x * 256u) / PAIR_RIGID_THREADS;
    if (lid == 0u) {
        let r = pair_bond_ranges[min(body, arrayLength(&pair_bond_ranges) - 1u)];
        let on = body < arrayLength(&pair_bond_ranges) && pool_live(pair_bond_range_live[body >> 5u], body);
        pair_rigid_first = r.first;
        pair_rigid_count = select(0u, r.count, on);
        pair_rigid_colors = select(0u, min(r.colors, PAIR_RIGID_COLORS), on);
    }
    let count = workgroupUniformLoad(&pair_rigid_count);
    let colors = workgroupUniformLoad(&pair_rigid_colors);
    let first = workgroupUniformLoad(&pair_rigid_first);
    if (lid == 0u) { pair_rigid_start[colors] = count; }
    for (var t = 0u; t < PAIR_RIGID_ROUNDS; t++) {
        let k = lid + t * PAIR_RIGID_THREADS;
        if (k >= count) { break; }
        let c = pair_bonds[first + k].color;
        let prev = pair_bonds[first + max(k, 1u) - 1u].color;
        if (color_begins(k, c, prev, PAIR_RIGID_COLORS)) { pair_rigid_start[c] = k; }
    }
    workgroupBarrier();
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn bond_rigid_mark_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let c = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (c >= arrayLength(&pair_bonds) || !pair_rigid_on(c)) { return; }
    let bond = pair_bonds[c];
    pair_bonds[c].start = vec4f(pair_min_image(pair_particles[bond.i].pos.xyz - pair_particles[bond.j].pos.xyz), 0.0);
}

@compute @workgroup_size(256)
fn bond_rigid_positions_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    pair_rigid_setup(gid3, nwg, lid);
    let colors = workgroupUniformLoad(&pair_rigid_colors);
    let first = workgroupUniformLoad(&pair_rigid_first);
    for (var it = 0u; it < PAIR_RIGID_ITERATIONS; it++) {
        if (it >= pair.flags.z) { break; }
        for (var color = 0u; color < PAIR_RIGID_COLORS; color++) {
            if (color >= colors) { break; }
            let begin = pair_rigid_start[color];
            let end = pair_rigid_start[color + 1u];
            for (var t = 0u; t < PAIR_RIGID_ROUNDS; t++) {
                let k = begin + lid + t * PAIR_RIGID_THREADS;
                if (k >= end) { break; }
                pair_rigid_position(first + k);
            }
            // A cor seguinte vê as posições desta (Gauss-Seidel por cor).
            storageBarrier();
            workgroupBarrier();
        }
    }
}

@compute @workgroup_size(256)
fn bond_rigid_velocities_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    pair_rigid_setup(gid3, nwg, lid);
    let colors = workgroupUniformLoad(&pair_rigid_colors);
    let first = workgroupUniformLoad(&pair_rigid_first);
    for (var it = 0u; it < PAIR_RIGID_ITERATIONS; it++) {
        if (it >= pair.flags.z) { break; }
        for (var color = 0u; color < PAIR_RIGID_COLORS; color++) {
            if (color >= colors) { break; }
            let begin = pair_rigid_start[color];
            let end = pair_rigid_start[color + 1u];
            for (var t = 0u; t < PAIR_RIGID_ROUNDS; t++) {
                let k = begin + lid + t * PAIR_RIGID_THREADS;
                if (k >= end) { break; }
                pair_rigid_velocity(first + k);
            }
            storageBarrier();
            workgroupBarrier();
        }
    }
}
