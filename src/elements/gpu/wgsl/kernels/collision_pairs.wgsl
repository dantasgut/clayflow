// Os pares candidatos entre formas (spec 046, R4), para o solver de corpos com formas: cada forma de um corpo que se
// move contra as formas de caixa finita cuja caixa toca a dela, alargada pela margem do movimento do subpasso
// (`margin_scale · (|v| + |ω|·R) · dt_sub + skin`, com a velocidade do subpasso — a mesma da profundidade preditiva da
// fase estreita). Um par é (o corpo dono da forma A, o slot da forma B no pool do tipo dela), numa lista por tipo de B,
// com teto e contador de estouro. Os planos e as superfícies não entram: são testados contra todos os corpos.
// O filtro: formas do mesmo corpo não formam par; a camada de uma tem de estar na máscara da outra.
//
// Requer: `collision_near` (o índice das formas), `collider_bodies`, `collision_pairs` (os parâmetros), `pair_counts`,
// `box_pairs`, `sphere_pairs`, `np_args`, `time`.

// A forma `k` é de um corpo que se move? Devolve o corpo (`NONE`: não gera pares).
fn collision_pair_body(k: u32) -> u32 {
    if (collision_shape_word(k, COLLISION_WORD_LEVEL) == NONE) { return NONE; }
    let owner = collision_shape_owner(k);
    if (owner == NONE) { return NONE; }
    // Corpo fixo não gera contato (a fase estreita descarta inv_mass = 0).
    if (collider_bodies[owner].pos.w == 0.0) { return NONE; }
    return owner;
}

// A margem do movimento do corpo `owner` neste subpasso, para uma forma de caixa `[lo, hi]`.
fn collision_pair_margin(owner: u32, lo: vec3f, hi: vec3f) -> f32 {
    let body = collider_bodies[owner];
    let radius = 0.5 * length(hi - lo);
    let speed = length(body.vel.xyz) + length(body.omega.xyz) * radius;
    return collision_pairs.margin_scale * speed * time_substep_dt(collision_pairs.substeps) + collision_pairs.skin;
}

// As formas `a` (do corpo `body`) e `b` podem formar par?
fn collision_pair_allowed(a: u32, body: u32, b: u32) -> bool {
    if (b == a || collision_shape_word(b, COLLISION_WORD_LEVEL) == NONE) { return false; }
    if (collision_shape_owner(b) == body) { return false; }
    return (collision_shape_word(a, COLLISION_WORD_LAYER) & collision_shape_word(b, COLLISION_WORD_MASK)) != 0u
        && (collision_shape_word(b, COLLISION_WORD_LAYER) & collision_shape_word(a, COLLISION_WORD_MASK)) != 0u;
}

fn collision_pair_emit(body: u32, b: u32) {
    let is_box = collision_shape_word(b, COLLISION_WORD_TYPE) == COLLISION_SHAPE_BOX;
    let slot = collision_shape_word(b, COLLISION_WORD_SLOT);
    var k: u32;
    if (is_box) { k = atomicAdd(&pair_counts.boxes, 1u); } else { k = atomicAdd(&pair_counts.spheres, 1u); }
    if (k >= collision_pairs.pair_capacity) {
        atomicAdd(&pair_counts.overflow, 1u);
        return;
    }
    if (is_box) {
        box_pairs[k] = CandidatePair(body, slot);
    } else {
        sphere_pairs[k] = CandidatePair(body, slot);
    }
}

// Pelo índice das formas: todas (poucas formas) ou a grade por níveis.
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_pairs_grid_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let a = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (a >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    let body = collision_pair_body(a);
    if (body == NONE) { return; }
    let lo = collision_shape_vec(a, COLLISION_WORD_MIN);
    let hi = collision_shape_vec(a, COLLISION_WORD_MAX);
    let margin = vec3f(collision_pair_margin(body, lo, hi));
    var near = collision_box_begin(lo - margin, hi + margin, collision_shape_block(a));
    while (collision_near_next(&near)) {
        let b = near.shape;
        if (!collision_pair_allowed(a, body, b)) { continue; }
        // Com poucas formas a consulta devolve todas: a caixa é conferida aqui.
        if (!collision_near_reaches(near, b)) { continue; }
        collision_pair_emit(body, b);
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
