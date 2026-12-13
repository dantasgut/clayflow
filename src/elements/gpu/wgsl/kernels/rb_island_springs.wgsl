// As molas ligam os dois corpos numa ilha (spec 046, R12; `island_label.wgsl`): uma meia rodada do rótulo, depois da
// dos contatos — cada mola viva entre dois corpos que se movem dá aos dois o menor dos rótulos deles (lidos da cópia).
// Requer: `pool_live`, `rb_params`, `bodies` (leitura), `rb_springs`, `rb_spring_live`, `rb_island_label`,
// `rb_island_before`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_island_springs_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= arrayLength(&rb_springs) || !pool_live(rb_spring_live[k >> 5u], k)) { return; }
    let a = rb_springs[k].bodyA;
    let b = rb_springs[k].bodyB;
    if (a == b || a >= rb_params.body_count || b >= rb_params.body_count) { return; }
    if (bodies[a].pos.w == 0.0 || bodies[b].pos.w == 0.0) { return; }
    let least = min(rb_island_before[a], rb_island_before[b]);
    atomicMin(&rb_island_label[a], least);
    atomicMin(&rb_island_label[b], least);
}
