// O tempo de impacto do corpo rígido rápido contra o colisor de superfície (spec 046, R9; T066): uma invocação por
// forma e superfície; a distância é a menor dos pontos de amostra da forma no campo (`collision_samples.wgsl`), menos o
// raio em volta de cada um e a folga do campo. Ver `rb_toi.wgsl`.
// Requer: `rb_toi` (o módulo das funções), `collision_samples`, `collider_set`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_toi_surface_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let index = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let first_surface = collision_head(COLLISION_HEAD_TAIL_START);
    let surfaces = collision_head(COLLISION_HEAD_COUNT) - first_surface;
    if (surfaces == 0u || index >= first_surface * surfaces) { return; }
    let ia = index / surfaces;
    let ib = first_surface + index % surfaces;
    if (collision_pair_body(ia) == NONE || !collision_pair_admits(ia, ib)) { return; }
    // A superfície que se move (o corpo de malha) fica com o contato preditivo do passo: o caminho dela no passo não
    // entra no avanço conservador.
    if (collision_shape_owner(ib) != NONE) { return; }
    // A cópia da superfície animada do passo (ver `collision_narrow_sdf.wgsl`).
    collider_time = collider_bodies[collision_shape_owner(ia)].step_shift.w;
    let block = collider_bodies[collision_shape_owner(ia)].block.xyz;
    let m = rb_toi_motion(ia, block);
    if (!rb_toi_fast(ia, m)) { return; }
    let field = surface_collider_first(collision_shape_word(ib, COLLISION_WORD_SLOT));
    let slack = surface_collider_margin(field);
    let stop = RB_TOI_STOP * collision_shape_size(ia);
    let bound = length(m.dp) + length(m.spin) * m.reach;
    if (bound < 1e-12) { return; }
    var t = 0.0;
    for (var k = 0u; k < RB_TOI_STEPS; k++) {
        var points: array<vec4f, COLLISION_SDF_SAMPLES>;
        let count = collision_sdf_samples(rb_toi_shape(ia, block, m, t), &points);
        var d = 3.0e38;
        for (var p = 0u; p < count; p++) {
            let hit = collider_hit_surface(field, block_absolute(block, points[p].xyz));
            if (hit.dist >= 1e30) { continue; }
            d = min(d, hit.dist - slack - points[p].w);
        }
        if (d <= stop) {
            if (k == 0u) { return; }
            break;
        }
        t += d / bound;
        if (t >= 1.0) { return; }
    }
    rb_toi_mark(ia, m, t);
}
