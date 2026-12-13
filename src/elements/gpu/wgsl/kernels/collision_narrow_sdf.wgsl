// A fase estreita contra o colisor de superfície (spec 046, R6): os pontos de amostra da forma no campo de distância
// (ou de alturas) da superfície, cada um com a distância e a normal do campo nele — o teste de antes, para todas as
// formas. Uma invocação por (forma, superfície); os quatro pontos mais fundos viram contato.
// Os pontos de amostra são os de `collision_samples.wgsl`.
// Requer: `collision_narrow`, `collision_samples`, `surface_collider_hit`, `collider_counts`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_narrow_sdf_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let index = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let first_surface = collision_head(COLLISION_HEAD_TAIL_START);
    let surfaces = collision_head(COLLISION_HEAD_COUNT) - first_surface;
    if (surfaces == 0u || index >= first_surface * surfaces) { return; }
    let ia = index / surfaces;
    let ib = first_surface + index % surfaces;
    if (collision_pair_body(ia) == NONE) { return; }
    let block = collider_bodies[collision_shape_owner(ia)].block.xyz;
    let a = collision_world_shape(ia, block);
    var b: CollisionWorldShape;
    b.kind = COLLISION_SHAPE_SURFACE;
    b.body = NONE;
    let field = surface_collider_first(collision_shape_word(ib, COLLISION_WORD_SLOT));
    let slack = surface_collider_margin(field);
    let margin = collision_pair_reach(ia, ib, collision_pair_margin_of(ia));
    var points: array<vec4f, COLLISION_SDF_SAMPLES>;
    let count = collision_sdf_samples(a, &points);
    // A distância e a normal do campo em cada ponto (a superfície está no mundo absoluto, spec 044: o ponto do bloco do
    // corpo levado a ele, em f32); os que dão contato neste intervalo.
    var gaps: array<f32, COLLISION_SDF_SAMPLES>;
    var normals: array<vec3f, COLLISION_SDF_SAMPLES>;
    var found = 0u;
    for (var k = 0u; k < count; k++) {
        let hit = collider_hit_surface(field, block_absolute(block, points[k].xyz));
        gaps[k] = 3.0e38;
        if (hit.dist >= 1e30) { continue; }
        let gap = hit.dist - slack - points[k].w;
        // Só os pontos a menos da margem de movimento da forma no passo.
        if (gap > margin || !collision_contact_exists(gap)) { continue; }
        gaps[k] = gap;
        normals[k] = hit.normal;
        found += 1u;
    }
    // Os quatro mais fundos, cada um com a normal do campo no ponto dele.
    let emit = min(found, COLLISION_PAIR_CONTACTS);
    if (emit == 0u) { return; }
    let first = collision_contacts_reserve(emit);
    if (first == ATOMIC_ALLOC_FULL) { return; }
    for (var n = 0u; n < emit; n++) {
        var best = 0u;
        for (var k = 1u; k < count; k++) {
            if (gaps[k] < gaps[best]) { best = k; }
        }
        let point = points[best].xyz - normals[best] * (gaps[best] + points[best].w);
        collision_contact_write(first, n, ia, ib, a, b, point, normals[best], gaps[best], best, emit);
        gaps[best] = 3.0e38;
    }
}
