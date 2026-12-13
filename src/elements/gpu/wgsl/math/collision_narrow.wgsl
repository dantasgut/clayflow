// O par de formas de uma invocação da fase estreita (spec 046, R6): lido da lista da classe, com as duas formas no
// mundo — no referencial do bloco do corpo A (o contato fica gravado nele, spec 044) — e a margem do par.
// Requer: `collision_pair`, `collision_world`, `collision_contact`, `collision_pair_list_read`, `pair_counts_read`.

struct CollisionNarrowPair {
    valid: bool,
    ia: u32,
    ib: u32,
    a: CollisionWorldShape,
    b: CollisionWorldShape,
    // O alcance do contato do par: a soma das margens de movimento das duas formas no intervalo, até a menor medida
    // delas (`collision_pair_reach`).
    margin: f32,
}

// O par `index` da lista da classe `class` (inválido além da contagem).
fn collision_narrow_pair(group: u32, index: u32) -> CollisionNarrowPair {
    var out: CollisionNarrowPair;
    out.valid = index < min(pair_counts_read[group], collision_pairs.pair_capacity);
    if (!out.valid) { return out; }
    let pair = collision_pair_list_read[group * collision_pairs.pair_capacity + index];
    out.ia = pair.a;
    out.ib = pair.b;
    let frame = collider_bodies[collision_shape_owner(pair.a)].block.xyz;
    out.a = collision_world_shape(pair.a, frame);
    out.b = collision_world_shape(pair.b, frame);
    out.margin = collision_pair_reach(
        pair.a, pair.b, collision_pair_margin_of(pair.a) + collision_pair_margin_of(pair.b),
    );
    return out;
}

// Os extremos do eixo de uma cápsula no mundo.
fn collision_capsule_axis(s: CollisionWorldShape) -> array<vec3f, 2> {
    let half = quat_rotate_vec(s.rot, vec3f(0.0, s.dims.x, 0.0));
    return array<vec3f, 2>(s.pos - half, s.pos + half);
}
