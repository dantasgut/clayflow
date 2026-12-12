// A fase estreita entre convexos quaisquer (spec 046, R6): o cilindro, o cone e a caixa e o casco arredondados, entre
// si e contra os poliedros. A direção e a distância pelo GJK (pelo EPA, se as formas se cobrem); os pontos do contato
// pela direção da normal e pelas quatro vizinhas dela — o ponto de apoio de A em cada uma, com a profundidade pela
// distância de B nele, e o de B, com a de A —, mais o par de pontos mais próximos (o do EPA só se está mesmo no
// contato), reduzidos a quatro. A referência em 64 bits é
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
    let size = COLLISION_MANIFOLD_DISTINCT * max(
        max(max(pair.a.dims.x, pair.a.dims.y), pair.a.dims.z), max(max(pair.b.dims.x, pair.b.dims.y), max(pair.b.dims.z, 1e-6)),
    );
    var deep = false;
    var depth = 0.0;
    if (g.overlap) {
        let e = epa_penetration(pair.a, pair.b, g);
        // Sem direção (o politopo degenerou), a que afasta os centros.
        let between = pair.a.pos - pair.b.pos;
        m.normal = select(vec3f(0.0, 1.0, 0.0), normalize(between), dot(between, between) > 1e-12);
        if (abs(dot(e.normal, e.normal) - 1.0) < 1e-3) { m.normal = e.normal; }
        depth = e.depth;
        // O ponto do EPA vale se está mesmo no contato (em B e dentro de A): numa pose degenerada — vértice contra
        // vértice, faces que empatam — os pesos dele podem cair longe; aí o ponto mais fundo é o de apoio, abaixo.
        let on_a = collision_world_distance(pair.a, e.point_b).dist;
        let on_b = collision_world_distance(pair.b, e.point_b).dist;
        if (on_a < size && abs(on_b) < size) {
            collision_manifold_add(&m, e.point_b, -depth, 0u);
        } else {
            deep = true;
        }
    } else {
        if (g.distance > pair.margin) { return; }
        m.normal = normalize(g.point_a - g.point_b);
        collision_manifold_add(&m, g.point_b, g.distance, 0u);
    }
    let n = m.normal;
    // O ponto de A mais para dentro de B na direção do contato, com a distância de B nele; e o de B, com a de A. Sem o
    // ponto do EPA, o mais fundo dos dois leva a profundidade dele.
    {
        let pa = collision_world_support(pair.a, -n);
        var on_b = collision_world_distance(pair.b, pa).dist;
        let pb = collision_world_support(pair.b, n);
        var on_a = collision_world_distance(pair.a, pb).dist;
        let at_b = pa - n * on_b;
        if (deep) {
            if (on_b <= on_a) { on_b = -depth; } else { on_a = -depth; }
        }
        if (on_b <= pair.margin) { collision_manifold_add_distinct(&m, at_b, on_b, 9u, size); }
        if (on_a <= pair.margin) { collision_manifold_add_distinct(&m, pb, on_a, 10u, size); }
    }
    let t = collision_tangents(n);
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
