// A fase estreita por conta direta (spec 046, R6): a esfera contra qualquer forma (a distância da outra no centro da
// esfera), a cápsula contra qualquer forma (os dois eixos mais próximos; o mínimo da distância da outra ao longo do
// eixo) e o plano contra toda forma de corpo que se move. A referência em 64 bits é `physics/reference/pairs.ts`
// (`pointPair`, `segmentPair`, `planePair`).
// Requer: `collision_narrow`, `sat` (os segmentos mais próximos).

// Passos da busca de seção áurea do mínimo da distância ao longo do eixo da cápsula.
const COLLISION_SEGMENT_STEPS: u32 = 28u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_narrow_point_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let pair = collision_narrow_pair(COLLISION_CLASS_POINT, gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
    if (!pair.valid) { return; }
    var m: CollisionManifold;
    m.count = 0u;
    if (pair.a.kind == COLLISION_SHAPE_SPHERE) {
        // O ponto na superfície de B: do centro da esfera, a distância de B de volta pela normal.
        let hit = collision_world_distance(pair.b, pair.a.pos);
        m.normal = hit.normal;
        collision_manifold_add(&m, pair.a.pos - hit.normal * hit.dist, hit.dist - pair.a.dims.x, 0u);
    } else {
        // B é a esfera: a normal de B para A é a contrária da de A no centro de B.
        let hit = collision_world_distance(pair.a, pair.b.pos);
        m.normal = -hit.normal;
        collision_manifold_add(&m, pair.b.pos - hit.normal * pair.b.dims.x, hit.dist - pair.b.dims.x, 0u);
    }
    if (m.points[0].gap > pair.margin) { return; }
    collision_contacts_emit(pair.ia, pair.ib, pair.a, pair.b, &m);
}

// Um contato da cápsula `c` (o ponto `p` do eixo dela, a distância `hit` da outra forma nele): no sentido da cápsula
// para a outra (`flip`: a cápsula é B), o ponto fica na superfície de B e a normal vai de B para A.
fn collision_segment_add(
    m: ptr<function, CollisionManifold>, p: vec3f, hit: ColliderHit, radius: f32, feature: u32, flip: bool,
) {
    let gap = hit.dist - radius;
    if (flip) {
        // A cápsula é B: o ponto na superfície dela (o do eixo, do raio para a outra forma).
        (*m).normal = -hit.normal;
        collision_manifold_add(m, p - hit.normal * radius, gap, feature);
    } else {
        (*m).normal = hit.normal;
        collision_manifold_add(m, p - hit.normal * hit.dist, gap, feature);
    }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_narrow_segment_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let pair = collision_narrow_pair(COLLISION_CLASS_SEGMENT, gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
    if (!pair.valid) { return; }
    var m: CollisionManifold;
    m.count = 0u;
    if (pair.a.kind == COLLISION_SHAPE_CAPSULE && pair.b.kind == COLLISION_SHAPE_CAPSULE) {
        // Duas cápsulas: os pontos mais próximos dos dois eixos; com os eixos paralelos, os dois extremos do trecho em
        // que se cobrem.
        let ea = collision_capsule_axis(pair.a);
        let eb = collision_capsule_axis(pair.b);
        let da = ea[1] - ea[0];
        let db = eb[1] - eb[0];
        let ra = pair.a.dims.y;
        let rb = pair.b.dims.y;
        var s = array<f32, 2>(0.0, 0.0);
        var t = array<f32, 2>(0.0, 0.0);
        var feature = array<u32, 2>(0u, 0u);
        var count = 1u;
        let parallel = length(cross(da, db)) <= 1e-4 * length(da) * length(db);
        var covered = false;
        if (parallel && dot(da, da) > 1e-12 && dot(db, db) > 1e-12) {
            let along0 = dot(eb[0] - ea[0], da) / dot(da, da);
            let along1 = dot(eb[1] - ea[0], da) / dot(da, da);
            let lo = max(0.0, min(along0, along1));
            let hi = min(1.0, max(along0, along1));
            if (hi - lo > 1e-4) {
                covered = true;
                count = 2u;
                s = array<f32, 2>(lo, hi);
                for (var k = 0u; k < 2u; k++) {
                    t[k] = clamp(dot(ea[0] + da * s[k] - eb[0], db) / dot(db, db), 0.0, 1.0);
                    feature[k] = k + 1u;
                }
            }
        }
        if (!covered) {
            let st = sat_closest_segments(ea[0], ea[1], eb[0], eb[1]);
            s[0] = st.x;
            t[0] = st.y;
        }
        for (var k = 0u; k < count; k++) {
            let p = ea[0] + da * s[k];
            let q = eb[0] + db * t[k];
            let d = p - q;
            let dist = length(d);
            let n = select(vec3f(0.0, 1.0, 0.0), d / dist, dist > 1e-8);
            m.normal = n;
            collision_manifold_add(&m, q + n * rb, dist - ra - rb, feature[k]);
        }
    } else {
        // A cápsula contra outra forma: o mínimo da distância da outra ao longo do eixo (a distância a um convexo ao
        // longo de uma reta é convexa: a seção áurea acha o mínimo) e as duas pontas — as pontas a até a margem do
        // mínimo dão dois contatos (a cápsula deitada).
        let flip = pair.a.kind != COLLISION_SHAPE_CAPSULE;
        var capsule = pair.a;
        var other = pair.b;
        if (flip) {
            capsule = pair.b;
            other = pair.a;
        }
        let e = collision_capsule_axis(capsule);
        let d = e[1] - e[0];
        let radius = capsule.dims.y;
        let golden = 0.6180339887;
        var lo = 0.0;
        var hi = 1.0;
        var x1 = hi - golden * (hi - lo);
        var x2 = lo + golden * (hi - lo);
        var f1 = collision_world_distance(other, e[0] + d * x1).dist;
        var f2 = collision_world_distance(other, e[0] + d * x2).dist;
        for (var k = 0u; k < COLLISION_SEGMENT_STEPS; k++) {
            if (f1 <= f2) {
                hi = x2;
                x2 = x1;
                f2 = f1;
                x1 = hi - golden * (hi - lo);
                f1 = collision_world_distance(other, e[0] + d * x1).dist;
            } else {
                lo = x1;
                x1 = x2;
                f1 = f2;
                x2 = lo + golden * (hi - lo);
                f2 = collision_world_distance(other, e[0] + d * x2).dist;
            }
        }
        let best = 0.5 * (lo + hi);
        let at_best = collision_world_distance(other, e[0] + d * best);
        let at0 = collision_world_distance(other, e[0]);
        let at1 = collision_world_distance(other, e[1]);
        let least = min(at_best.dist, min(at0.dist, at1.dist));
        let end0 = at0.dist <= least + pair.margin;
        let end1 = at1.dist <= least + pair.margin;
        if (end0 && end1) {
            collision_segment_add(&m, e[0], at0, radius, 1u, flip);
            collision_segment_add(&m, e[1], at1, radius, 2u, flip);
        } else {
            let one_end = end0 || end1;
            let t_end = select(0.0, 1.0, end1);
            if (!one_end || abs(best - t_end) > 1e-3) {
                collision_segment_add(&m, e[0] + d * best, at_best, radius, 0u, flip);
            }
            if (end0) { collision_segment_add(&m, e[0], at0, radius, 1u, flip); }
            if (end1) { collision_segment_add(&m, e[1], at1, radius, 2u, flip); }
        }
    }
    // Só os contatos a menos da margem do par.
    var kept: CollisionManifold;
    kept.normal = m.normal;
    kept.count = 0u;
    for (var k = 0u; k < m.count; k++) {
        if (m.points[k].gap <= pair.margin) {
            collision_manifold_add(&kept, m.points[k].point, m.points[k].gap, m.points[k].feature);
        }
    }
    collision_contacts_emit(pair.ia, pair.ib, pair.a, pair.b, &kept);
}

// O plano contra toda forma de corpo que se move: uma invocação por (forma, plano). A esfera: o ponto mais baixo. A
// cápsula: as duas pontas do eixo. As demais: os pontos de apoio em quatro direções vizinhas de −n (a face apoiada dá
// quatro, a aresta dois, o canto um).
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_narrow_plane_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let index = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let planes = collision_head(COLLISION_HEAD_HEAD_END);
    if (planes == 0u || index >= collision_head(COLLISION_HEAD_COUNT) * planes) { return; }
    let ia = index / planes;
    let ib = index % planes;
    if (collision_pair_body(ia) == NONE || !collision_pair_admits(ia, ib)) { return; }
    let frame = collider_bodies[collision_shape_owner(ia)].block.xyz;
    let a = collision_world_shape(ia, frame);
    // O plano é uma forma parada sem corpo: a normal e o deslocamento, no referencial do bloco do corpo A.
    var b: CollisionWorldShape;
    b.kind = COLLISION_SHAPE_PLANE;
    b.body = NONE;
    let plane = collision_shape_vec4(ib, COLLISION_WORD_DIMS);
    let n = normalize(plane.xyz);
    let offset = collision_plane_offset(plane.w, n, frame);
    let margin = collision_pair_reach(ia, ib, collision_pair_margin_of(ia));
    var m: CollisionManifold;
    m.count = 0u;
    m.normal = n;
    if (a.kind == COLLISION_SHAPE_SPHERE) {
        let gap = dot(n, a.pos) - offset - a.dims.x;
        collision_manifold_add(&m, a.pos - n * (gap + a.dims.x), gap, 0u);
    } else if (a.kind == COLLISION_SHAPE_CAPSULE) {
        let e = collision_capsule_axis(a);
        for (var k = 0u; k < 2u; k++) {
            let gap = dot(n, e[k]) - offset - a.dims.y;
            collision_manifold_add(&m, e[k] - n * (gap + a.dims.y), gap, k);
        }
    } else {
        let t = collision_tangents(n);
        let size = COLLISION_MANIFOLD_DISTINCT * max(max(a.dims.x, a.dims.y), max(a.dims.z, 1e-6));
        for (var k = 0u; k < 4u; k++) {
            let p = collision_world_support(a, collision_tilt(t, k) - n);
            let gap = dot(n, p) - offset;
            collision_manifold_add_distinct(&m, p - n * gap, gap, k, size);
        }
    }
    var kept: CollisionManifold;
    kept.normal = n;
    kept.count = 0u;
    for (var k = 0u; k < m.count; k++) {
        if (m.points[k].gap <= margin) {
            collision_manifold_add(&kept, m.points[k].point, m.points[k].gap, m.points[k].feature);
        }
    }
    collision_contacts_emit(ia, ib, a, b, &kept);
}
