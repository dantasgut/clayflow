// Os pares candidatos pelo índice das formas (spec 046, R4; `collision_pair.wgsl`): com poucas formas, todas contra
// todas; com muitas, pela grade por níveis. E a maior margem do subpasso e os argumentos do despacho indireto da fase
// estreita, comuns às estruturas.
// Requer: `collision_pair`, `collision_near`, `np_args`.

// A maior margem de movimento do subpasso entre as formas dos corpos que se movem (os bits de um f32 positivo seguem a
// ordem dos valores).
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_pairs_margin_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let a = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (a >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    let body = collision_pair_body(a);
    if (body == NONE) { return; }
    atomicMax(&pair_counts.margin, bitcast<u32>(collision_pair_margin_of(a, body)));
}

// Pelo índice das formas: todas (poucas formas) ou a grade por níveis. Cada forma procura nos níveis do seu tamanho
// para cima, com a caixa alargada pela maior margem do subpasso: no mesmo nível, emite o par dela; contra uma forma de
// nível acima, emite os dois sentidos (a maior não desce aos níveis das menores — a caixa dela cobriria células demais).
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_pairs_grid_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let a = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (a >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    let level = collision_shape_word(a, COLLISION_WORD_LEVEL);
    if (level == NONE) { return; }
    let body_a = collision_pair_body(a);
    var margin_a = 0.0;
    if (body_a != NONE) { margin_a = collision_pair_margin_of(a, body_a); }
    let side = collision_pair_side(a, body_a, margin_a);
    let reach = vec3f(max(margin_a, bitcast<f32>(atomicLoad(&pair_counts.margin))));
    var near = collision_levels_begin(
        collision_shape_vec(a, COLLISION_WORD_MIN) - reach, collision_shape_vec(a, COLLISION_WORD_MAX) + reach,
        collision_shape_block(a), ~((1u << level) - 1u),
    );
    while (collision_near_next(&near)) {
        let b = near.shape;
        let other = collision_shape_word(b, COLLISION_WORD_LEVEL);
        // A forma menor é quem acha esta (e as sem caixa finita não formam par).
        if (other == NONE || other < level) { continue; }
        if (body_a != NONE && collision_pair_hits(side, b)) { collision_pair_emit(body_a, b); }
        if (other != level) { collision_pair_back(b, a); }
    }
}

// ── Argumentos do despacho indireto da fase estreita (caixas, esferas) ───────────────────────────────────────────

// Grupos de `WORKGROUP_SIZE` para os pares (até a capacidade), distribuídos em x/y dentro do limite por dimensão (como
// `Dispatcher.invocations`).
fn collision_pair_groups(pairs: u32) -> vec3u {
    let groups = (min(pairs, collision_pairs.pair_capacity) + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
    return vec3u(min(groups, 65535u), select(1u, (groups + 65534u) / 65535u, groups > 65535u), 1u);
}

@compute @workgroup_size(1)
fn collision_pairs_args_main() {
    let b = collision_pair_groups(atomicLoad(&pair_counts.boxes));
    let s = collision_pair_groups(atomicLoad(&pair_counts.spheres));
    np_args.box_x = b.x;
    np_args.box_y = b.y;
    np_args.box_z = b.z;
    np_args.sphere_x = s.x;
    np_args.sphere_y = s.y;
    np_args.sphere_z = s.z;
}
