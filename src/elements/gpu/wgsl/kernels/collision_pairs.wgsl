// Os pares candidatos pelo índice das formas (spec 046, R4; `collision_pair.wgsl`): com poucas formas, todas contra
// todas; com muitas, pela grade por níveis. E a maior margem do intervalo e os argumentos do despacho indireto da fase
// estreita, comuns às estruturas.
// Requer: `collision_pair`, `collision_near`, `np_args`.

// A maior margem de movimento do intervalo entre as formas dos corpos que se movem (os bits de um f32 positivo seguem a
// ordem dos valores): quem procura alarga a caixa dela por a sua margem mais esta — cobre a margem de qualquer par.
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_pairs_margin_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let a = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (a >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    if (collision_pair_body(a) == NONE) { return; }
    atomicMax(&pair_counts[COLLISION_PAIR_MARGIN], bitcast<u32>(collision_pair_margin_of(a)));
}

// Pelo índice das formas: todas (poucas formas) ou a grade por níveis. Cada forma procura nos níveis do seu tamanho
// para cima (a maior não desce aos níveis das menores — a caixa dela cobriria células demais): acha as do mesmo nível
// (o par sai da de menor índice) e as dos níveis de cima.
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_pairs_grid_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let a = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (a >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    let level = collision_shape_word(a, COLLISION_WORD_LEVEL);
    if (level == NONE) { return; }
    let reach = vec3f(collision_pair_margin_of(a) + bitcast<f32>(atomicLoad(&pair_counts[COLLISION_PAIR_MARGIN])));
    var near = collision_levels_begin(
        collision_shape_vec(a, COLLISION_WORD_MIN) - reach, collision_shape_vec(a, COLLISION_WORD_MAX) + reach,
        collision_shape_block(a), ~((1u << level) - 1u),
    );
    while (collision_near_next(&near)) {
        let b = near.shape;
        let other = collision_shape_word(b, COLLISION_WORD_LEVEL);
        // A forma menor é quem acha esta; no mesmo nível, a de menor índice (e as sem caixa finita não formam par).
        if (other == NONE || other < level || (other == level && b <= a)) { continue; }
        collision_pair_try(a, b);
    }
}

// ── Argumentos do despacho indireto da fase estreita (uma entrada por classe de par) ─────────────────────────────

// Grupos de `WORKGROUP_SIZE` para os pares (até a capacidade), distribuídos em x/y dentro do limite por dimensão (como
// `Dispatcher.invocations`).
fn collision_pair_groups(pairs: u32) -> vec3u {
    let groups = (min(pairs, collision_pairs.pair_capacity) + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
    return vec3u(min(groups, 65535u), select(1u, (groups + 65534u) / 65535u, groups > 65535u), 1u);
}

@compute @workgroup_size(1)
fn collision_pairs_args_main() {
    for (var group = 0u; group < COLLISION_CLASSES; group++) {
        np_args[group] = vec4u(collision_pair_groups(atomicLoad(&pair_counts[group])), 0u);
    }
}
