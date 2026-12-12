// A fase estreita contra o colisor de superfície (spec 046, R6): os pontos de amostra da forma no campo de distância
// (ou de alturas) da superfície, cada um com a distância e a normal do campo nele — o teste de antes, para todas as
// formas. Uma invocação por (forma, superfície); os quatro pontos mais fundos viram contato.
// Os pontos de amostra: a esfera, o centro; a cápsula, as pontas e o meio do eixo; a caixa, os oito cantos; o casco, os
// vértices (até dezesseis, espaçados); o cilindro e o cone, o centro de cada tampa, quatro pontos de cada borda e o
// vértice — cada um com o raio da forma em volta (o da esfera e da cápsula; o arredondamento das demais).
// Requer: `collision_narrow`, `sat` (os vértices), `surface_collider_hit`, `collider_counts`.

// Pontos de amostra de uma forma, no máximo.
const COLLISION_SDF_SAMPLES: u32 = 16u;

// Os pontos de amostra da forma no mundo (o raio em volta de cada um em `w`) e quantos são.
fn collision_sdf_samples(s: CollisionWorldShape, points: ptr<function, array<vec4f, COLLISION_SDF_SAMPLES>>) -> u32 {
    if (s.kind == COLLISION_SHAPE_SPHERE) {
        (*points)[0] = vec4f(s.pos, s.dims.x);
        return 1u;
    }
    if (s.kind == COLLISION_SHAPE_CAPSULE) {
        let e = collision_capsule_axis(s);
        (*points)[0] = vec4f(e[0], s.dims.y);
        (*points)[1] = vec4f(e[1], s.dims.y);
        (*points)[2] = vec4f(s.pos, s.dims.y);
        return 3u;
    }
    if (s.kind == COLLISION_SHAPE_BOX || s.kind == COLLISION_SHAPE_CONVEX) {
        let total = sat_vertex_count(s);
        let count = min(total, COLLISION_SDF_SAMPLES);
        for (var k = 0u; k < count; k++) {
            (*points)[k] = vec4f(sat_vertex(s, (k * total) / count), s.dims.w);
        }
        return count;
    }
    // O cilindro e o cone: a base (y = −h; o raio da base) e o topo (o raio do cilindro; o vértice no cone).
    let h = s.dims.x;
    let top = select(s.dims.y, 0.0, s.kind == COLLISION_SHAPE_CONE);
    var count = 0u;
    for (var side = 0u; side < 2u; side++) {
        let y = select(-h, h, side == 1u);
        let r = select(s.dims.y, top, side == 1u);
        (*points)[count] = vec4f(s.pos + quat_rotate_vec(s.rot, vec3f(0.0, y, 0.0)), s.dims.w);
        count += 1u;
        if (r <= 0.0) { continue; }
        for (var k = 0u; k < 4u; k++) {
            let angle = f32(k) * 1.5707963268;
            (*points)[count] = vec4f(
                s.pos + quat_rotate_vec(s.rot, vec3f(r * cos(angle), y, r * sin(angle))), s.dims.w,
            );
            count += 1u;
        }
    }
    return count;
}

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
    let margin = collision_pair_margin_of(ia);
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
