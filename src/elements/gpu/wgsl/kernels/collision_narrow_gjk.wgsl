// A fase estreita entre convexos quaisquer (spec 046, R6): o cilindro, o cone e a caixa e o casco arredondados, entre
// si e contra os poliedros. A direção e a distância pelo GJK (pelo EPA, se as formas se cobrem); os pontos do contato
// pelas quatro direções vizinhas da normal — o ponto de apoio de A em cada uma, com a profundidade pela distância de B
// nele, e o de B, com a de A —, mais o par de pontos mais próximos, reduzidos a quatro. A referência em 64 bits é
// `physics/reference/pairs.ts` (`convexPair`).
// Requer: `collision_narrow`, `gjk`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_narrow_gjk_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let pair = collision_narrow_pair(COLLISION_CLASS_CONVEX, gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
    if (!pair.valid) { return; }
    let g = gjk_distance(pair.a, pair.b);
    var m: CollisionManifold;
    m.count = 0u;
    if (g.overlap) {
        let e = epa_penetration(pair.a, pair.b, g);
        m.normal = e.normal;
        collision_manifold_add(&m, e.point_b, -e.depth, 0u);
    } else {
        if (g.distance > pair.margin) { return; }
        m.normal = normalize(g.point_a - g.point_b);
        collision_manifold_add(&m, g.point_b, g.distance, 0u);
    }
    let n = m.normal;
    let t = collision_tangents(n);
    let size = 1e-3 * max(
        max(max(pair.a.dims.x, pair.a.dims.y), pair.a.dims.z), max(max(pair.b.dims.x, pair.b.dims.y), max(pair.b.dims.z, 1e-6)),
    );
    for (var k = 0u; k < 4u; k++) {
        let tilt = collision_tilt(t, k);
        // O ponto de A voltado para B numa direção vizinha, e a distância de B nele.
        let pa = collision_world_support(pair.a, tilt - n);
        let on_b = collision_world_distance(pair.b, pa).dist;
        if (on_b <= pair.margin) { collision_manifold_add_distinct(&m, pa - n * on_b, on_b, 1u + k, size); }
        // O de B voltado para A, e a distância de A nele.
        let pb = collision_world_support(pair.b, tilt + n);
        let on_a = collision_world_distance(pair.a, pb).dist;
        if (on_a <= pair.margin) { collision_manifold_add_distinct(&m, pb, on_a, 5u + k, size); }
    }
    collision_contacts_emit(pair.ia, pair.ib, pair.a, pair.b, &m);
}
