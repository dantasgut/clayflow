// A fase estreita contra o colisor de superfície (spec 046, R6): os pontos de amostra da forma no campo de distância
// (ou de alturas) da superfície, cada um com a distância e a normal do campo nele — o teste de antes, para todas as
// formas. Uma invocação por (forma, superfície); os quatro pontos mais fundos viram contato.
// Os pontos de amostra são os de `collision_samples.wgsl`.
// Requer: `collision_narrow`, `collision_samples`, `surface_collider_hit`, `collider_counts`.

// A pose de uma superfície no referencial do contato (o bloco `frame`): as matrizes entre o espaço dela (o da entidade)
// e o do contato, e a das normais. Parada, pela transformação do cabeçalho; com dono (o corpo de malha, spec 046 T076),
// pela pose do corpo no passo (o centro de massa, a rotação) — o cabeçalho tem a do quadro anterior.
struct CollisionSurfacePose {
    owned: bool,
    field: u32,
    origin: vec3f,
    to_frame: mat4x4f,
    to_local: mat4x4f,
    normals: mat3x3f,
}

fn collision_surface_pose(ib: u32, field: u32, frame: vec3i) -> CollisionSurfacePose {
    var pose: CollisionSurfacePose;
    pose.field = field;
    pose.origin = vec3f(frame) * BLOCK_SIZE;
    let owner = collision_shape_owner(ib);
    pose.owned = owner != NONE;
    if (pose.owned) {
        let body = collider_bodies[owner];
        let pos = relative_point(body.block.xyz, body.pos_pred.xyz, frame, vec3f(0.0));
        let q = body.rot_pred;
        let r = mat3x3f(
            quat_rotate_vec(q, vec3f(1.0, 0.0, 0.0)), quat_rotate_vec(q, vec3f(0.0, 1.0, 0.0)),
            quat_rotate_vec(q, vec3f(0.0, 0.0, 1.0)),
        );
        let ri = mat3x3f(
            quat_rotate_vec_inv(q, vec3f(1.0, 0.0, 0.0)), quat_rotate_vec_inv(q, vec3f(0.0, 1.0, 0.0)),
            quat_rotate_vec_inv(q, vec3f(0.0, 0.0, 1.0)),
        );
        let com = body.com.xyz;
        // O espaço da malha é o da forma: o corpo está no centro de massa dela.
        pose.to_frame = mat4x4f(vec4f(r[0], 0.0), vec4f(r[1], 0.0), vec4f(r[2], 0.0), vec4f(pos - r * com, 1.0));
        pose.to_local = mat4x4f(vec4f(ri[0], 0.0), vec4f(ri[1], 0.0), vec4f(ri[2], 0.0), vec4f(com - ri * pos, 1.0));
        pose.normals = r;
        return pose;
    }
    let shift = mat4x4f(
        vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(pose.origin, 1.0),
    );
    let back = mat4x4f(
        vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(-pose.origin, 1.0),
    );
    let inv = mat4x4f(
        vec4f(surface_field3(field, 8u), 0.0), vec4f(surface_field3(field, 12u), 0.0),
        vec4f(surface_field3(field, 16u), 0.0), vec4f(surface_field3(field, 20u), 1.0),
    );
    pose.to_frame = back * surface_mesh_world(field);
    pose.to_local = inv * shift;
    pose.normals = mat3x3f(surface_field3(field, 24u), surface_field3(field, 28u), surface_field3(field, 32u));
    return pose;
}

// A distância e a normal da superfície no ponto `p` do referencial do contato.
fn collision_surface_query(pose: CollisionSurfacePose, p: vec3f) -> ColliderHit {
    if (!pose.owned) { return collider_hit_surface(pose.field, p + pose.origin); }
    let h = collider_hit_surface_local(pose.field, (pose.to_local * vec4f(p, 1.0)).xyz);
    if (h.dist >= 1e30) { return h; }
    return ColliderHit(h.dist, normalize(pose.normals * h.normal));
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
    // Um dos dois se move: a forma (o corpo dela) ou a superfície (o corpo de malha). O plano fica com a fase estreita
    // dele; a forma do próprio corpo de malha não colide com ele.
    let body_a = collision_pair_body(ia);
    let body_b = collision_moving_owner(ib);
    if (body_a == NONE && body_b == NONE) { return; }
    if (collision_shape_word(ia, COLLISION_WORD_TYPE) == COLLISION_SHAPE_PLANE || !collision_pair_admits(ia, ib)) { return; }
    let owner_b = collision_shape_owner(ib);
    if (owner_b != NONE && collision_shape_owner(ia) == owner_b) { return; }
    // O referencial e o tempo do passo: os do corpo que se move (a forma, se ela se move).
    let mover = select(body_a, body_b, body_a == NONE);
    collider_time = collider_bodies[mover].step_shift.w;
    let block = collider_bodies[mover].block.xyz;
    let a = collision_world_shape(ia, block);
    var b: CollisionWorldShape;
    b.kind = COLLISION_SHAPE_SURFACE;
    b.body = owner_b;
    let field = surface_collider_first(collision_shape_word(ib, COLLISION_WORD_SLOT));
    let pose = collision_surface_pose(ib, field, block);
    let slack = surface_collider_margin(field);
    // A margem do par: a da forma e, no corpo de malha, a do movimento dele (pela caixa do campo).
    var margin = collision_pair_margin_of(ia);
    if (body_b != NONE) {
        margin += collision_pair_margin(body_b, surface_field3(field, 0u), surface_field3(field, 4u));
    }
    margin = collision_pair_reach(ia, ib, margin);
    var points: array<vec4f, COLLISION_SDF_SAMPLES>;
    let count = collision_sdf_samples(a, &points);
    // Os candidatos: o ponto na superfície, a normal (de B para A), a folga e a feição.
    var spots: array<vec3f, COLLISION_SURFACE_CANDIDATES>;
    var gaps: array<f32, COLLISION_SURFACE_CANDIDATES>;
    var normals: array<vec3f, COLLISION_SURFACE_CANDIDATES>;
    var features: array<u32, COLLISION_SURFACE_CANDIDATES>;
    var found = 0u;
    // A distância e a normal do campo em cada ponto da forma; os que dão contato neste intervalo.
    for (var k = 0u; k < count; k++) {
        let hit = collision_surface_query(pose, points[k].xyz);
        if (hit.dist >= 1e30) { continue; }
        let gap = hit.dist - slack - points[k].w;
        // Só os pontos a menos da margem de movimento do par no passo.
        if (gap > margin || !collision_contact_exists(gap)) { continue; }
        spots[found] = points[k].xyz - hit.normal * (gap + points[k].w);
        gaps[found] = gap;
        normals[found] = hit.normal;
        features[found] = k;
        found += 1u;
    }
    // A malha com o contato pelos triângulos (spec 046, T073): o outro lado do par — os vértices e o ponto de cada
    // aresta dos triângulos na caixa da forma mais perto dela, contra a distância da forma (uma quina da malha contra a
    // face de uma caixa, uma aresta contra outra).
    let mesh = surface_mesh(field);
    if (mesh.count > 0u) {
        collision_mesh_features(mesh, pose, ia, a, block, slack, margin, &spots, &gaps, &normals, &features, &found);
    }
    // Os quatro mais fundos, cada um com a normal do ponto dele.
    let emit = min(found, COLLISION_PAIR_CONTACTS);
    if (emit == 0u) { return; }
    let first = collision_contacts_reserve(emit);
    if (first == ATOMIC_ALLOC_FULL) { return; }
    for (var n = 0u; n < emit; n++) {
        var best = 0u;
        for (var k = 1u; k < found; k++) {
            if (gaps[k] < gaps[best]) { best = k; }
        }
        if (body_a != NONE) {
            collision_contact_write(first, n, ia, ib, a, b, spots[best], normals[best], gaps[best], features[best], emit);
        } else {
            // Só a malha se move: ela é o lado A do contato (o solver empurra A); a normal vira e o ponto passa a ser o
            // da forma parada.
            let on_shape = spots[best] + normals[best] * gaps[best];
            collision_contact_write(first, n, ib, ia, b, a, on_shape, -normals[best], gaps[best], features[best], emit);
        }
        gaps[best] = 3.0e38;
    }
}

// Candidatos de contato, no máximo: os pontos de amostra da forma e os da malha.
const COLLISION_SURFACE_CANDIDATES: u32 = 64u;
// Passos da projeção alternada do ponto da aresta mais perto da forma.
const COLLISION_MESH_EDGE_STEPS: u32 = 4u;

// Um candidato a mais, se ele dá contato e há lugar.
fn collision_surface_add(
    spots: ptr<function, array<vec3f, COLLISION_SURFACE_CANDIDATES>>,
    gaps: ptr<function, array<f32, COLLISION_SURFACE_CANDIDATES>>,
    normals: ptr<function, array<vec3f, COLLISION_SURFACE_CANDIDATES>>,
    features: ptr<function, array<u32, COLLISION_SURFACE_CANDIDATES>>,
    found: ptr<function, u32>,
    spot: vec3f, gap: f32, normal: vec3f, feature: u32, margin: f32,
) {
    if (*found >= COLLISION_SURFACE_CANDIDATES || gap > margin || !collision_contact_exists(gap)) { return; }
    // O mesmo ponto já visto (um vértice e uma aresta são de vários triângulos).
    for (var k = 0u; k < *found; k++) {
        if (all(abs((*spots)[k] - spot) <= vec3f(1e-6))) { return; }
    }
    (*spots)[*found] = spot;
    (*gaps)[*found] = gap;
    (*normals)[*found] = normal;
    (*features)[*found] = feature;
    *found += 1u;
}

// Os vértices e as arestas dos triângulos da malha (de pose `pose`) na caixa da forma `a` (no bloco `block`), contra a
// distância dela: o contato no ponto da malha, com a normal contrária à da forma ali (de B para A) e a folga da forma
// menos a da malha.
fn collision_mesh_features(
    mesh: SurfaceMesh,
    pose: CollisionSurfacePose,
    ia: u32,
    a: CollisionWorldShape,
    block: vec3i,
    slack: f32,
    margin: f32,
    spots: ptr<function, array<vec3f, COLLISION_SURFACE_CANDIDATES>>,
    gaps: ptr<function, array<f32, COLLISION_SURFACE_CANDIDATES>>,
    normals: ptr<function, array<vec3f, COLLISION_SURFACE_CANDIDATES>>,
    features: ptr<function, array<u32, COLLISION_SURFACE_CANDIDATES>>,
    found: ptr<function, u32>,
) {
    let world = pose.to_frame;
    // A caixa da forma, alargada pela margem, no espaço da malha (os oito cantos levados a ele).
    let wlo = collision_shape_vec(ia, COLLISION_WORD_MIN) - vec3f(margin);
    let whi = collision_shape_vec(ia, COLLISION_WORD_MAX) + vec3f(margin);
    let shape_block = collision_shape_block(ia);
    var lo = vec3f(3.0e38);
    var hi = vec3f(-3.0e38);
    for (var c = 0u; c < 8u; c++) {
        let corner = vec3f(
            select(wlo.x, whi.x, (c & 1u) != 0u), select(wlo.y, whi.y, (c & 2u) != 0u), select(wlo.z, whi.z, (c & 4u) != 0u),
        );
        let local = (pose.to_local * vec4f(relative_point(shape_block, corner, block, vec3f(0.0)), 1.0)).xyz;
        lo = min(lo, local);
        hi = max(hi, local);
    }
    let pick = surface_mesh_pick(mesh, lo, hi);
    // A matriz das normais da malha (local → contato) e a volta (pela transposta da parte linear), para levar a normal
    // ao cone da feição.
    let to_world = pose.normals;
    let to_local = world;
    for (var i = 0u; i < pick.count; i++) {
        let t = pick.triangles[i];
        var v: array<vec3f, 3>;
        for (var k = 0u; k < 3u; k++) {
            v[k] = (world * vec4f(surface_mesh_vertex(mesh, t, k), 1.0)).xyz;
        }
        let a0 = surface_mesh_vertex(mesh, t, 0u);
        let face = normalize(cross(surface_mesh_vertex(mesh, t, 1u) - a0, surface_mesh_vertex(mesh, t, 2u) - a0));
        // As arestas que são quina (convexas, ou a borda de uma malha aberta): a plana e a côncava ficam com o contato
        // da face (os pontos da forma), e o vértice só entra se uma das arestas dele é quina.
        var sharp: array<bool, 3>;
        for (var k = 0u; k < 3u; k++) {
            sharp[k] = collision_mesh_sharp(mesh, t, k, face);
        }
        for (var k = 0u; k < 3u; k++) {
            if (!sharp[k] && !sharp[(k + 2u) % 3u]) { continue; }
            // O vértice: o cone entre a face e as vizinhas das duas arestas dele.
            let hv = collision_world_distance(a, v[k]);
            let nv = collision_mesh_normal(-hv.normal, face, surface_mesh_neighbor(mesh, t, k),
                surface_mesh_neighbor(mesh, t, (k + 2u) % 3u), to_world, to_local);
            collision_surface_add(spots, gaps, normals, features, found, v[k], hv.dist - slack, nv, 16u + k, margin);
        }
        for (var k = 0u; k < 3u; k++) {
            if (!sharp[k]) { continue; }
            // O ponto da aresta mais perto da forma: projeções alternadas (na forma, no segmento), que convergem para
            // o par de pontos mais próximos de dois convexos.
            let p0 = v[k];
            let p1 = v[(k + 1u) % 3u];
            let e = p1 - p0;
            let len2 = max(dot(e, e), 1e-20);
            var x = 0.5 * (p0 + p1);
            for (var s = 0u; s < COLLISION_MESH_EDGE_STEPS; s++) {
                let h = collision_world_distance(a, x);
                let on = x - h.normal * h.dist;
                x = p0 + e * clamp(dot(on - p0, e) / len2, 0.0, 1.0);
            }
            let he = collision_world_distance(a, x);
            let side = surface_mesh_neighbor(mesh, t, k);
            let ne = collision_mesh_normal(-he.normal, face, side, side, to_world, to_local);
            collision_surface_add(spots, gaps, normals, features, found, x, he.dist - slack, ne, 19u + k, margin);
        }
    }
}

// A normal do contato de uma feição da malha (no mundo), levada ao cone das normais dela (`surface_mesh_cone`, no espaço
// da malha). A que aponta para dentro da malha (a forma do outro lado da face) fica de fora: o contato não existe.
fn collision_mesh_normal(n: vec3f, face: vec3f, a: vec4f, b: vec4f, to_world: mat3x3f, to_local: mat4x4f) -> vec3f {
    // A normal do mundo de volta ao espaço da malha: pela transposta da parte linear da matriz de mundo.
    let local = normalize(vec3f(dot(to_local[0].xyz, n), dot(to_local[1].xyz, n), dot(to_local[2].xyz, n)));
    let cone = surface_mesh_cone(local, face, a, b);
    let w = to_world * cone;
    return normalize(w);
}

// A aresta `k` do triângulo `t` é quina: sem vizinha (a borda de uma malha aberta), ou com a face vizinha virada para fora
// dela (a normal vizinha com componente na direção que sai do triângulo pela aresta) — no espaço da malha.
fn collision_mesh_sharp(mesh: SurfaceMesh, t: u32, k: u32, face: vec3f) -> bool {
    let side = surface_mesh_neighbor(mesh, t, k);
    if (side.w < 0.5) { return true; }
    let p0 = surface_mesh_vertex(mesh, t, k);
    let p1 = surface_mesh_vertex(mesh, t, (k + 1u) % 3u);
    let p2 = surface_mesh_vertex(mesh, t, (k + 2u) % 3u);
    var out = normalize(cross(p1 - p0, face));
    if (dot(out, p2 - p0) > 0.0) { out = -out; }
    return dot(side.xyz, out) > 1e-4;
}

// ── O corpo de malha contra os planos e contra as outras superfícies (spec 046, T076) ───────────────────────────────

// O plano `ib` no referencial do contato (o bloco `frame`): a normal e o deslocamento.
fn collision_mesh_plane(ib: u32, frame: vec3i) -> vec4f {
    let plane = collision_shape_vec4(ib, COLLISION_WORD_DIMS);
    let n = normalize(plane.xyz);
    return vec4f(n, collision_plane_offset(plane.w, n, frame));
}

// Os vértices da malha do corpo `ia` (uma superfície com dono) abaixo do plano mais a margem, pela árvore: os nós cuja
// caixa fica toda acima saem; os quatro mais fundos viram contato (a normal é a do plano).
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_narrow_mesh_plane_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let index = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let first_surface = collision_head(COLLISION_HEAD_TAIL_START);
    let surfaces = collision_head(COLLISION_HEAD_COUNT) - first_surface;
    let planes = collision_head(COLLISION_HEAD_HEAD_END);
    if (surfaces == 0u || planes == 0u || index >= surfaces * planes) { return; }
    let ia = first_surface + index / planes;
    let ib = index % planes;
    let body = collision_moving_owner(ia);
    if (body == NONE || !collision_pair_admits(ia, ib)) { return; }
    let field = surface_collider_first(collision_shape_word(ia, COLLISION_WORD_SLOT));
    let mesh = surface_mesh(field);
    if (mesh.count == 0u) { return; }
    collider_time = collider_bodies[body].step_shift.w;
    let frame = collider_bodies[body].block.xyz;
    let pose = collision_surface_pose(ia, field, frame);
    let plane = collision_mesh_plane(ib, frame);
    let margin = collision_pair_margin(body, surface_field3(field, 0u), surface_field3(field, 4u))
        + collision_pairs.skin;
    // O plano no espaço da malha: a normal pela transposta da parte linear, o deslocamento pela translação.
    let w = pose.to_frame;
    let n_local = vec3f(dot(w[0].xyz, plane.xyz), dot(w[1].xyz, plane.xyz), dot(w[2].xyz, plane.xyz));
    let d_local = plane.w - dot(plane.xyz, w[3].xyz);
    let slack = surface_collider_margin(field);
    var m: CollisionManifold;
    m.count = 0u;
    m.normal = plane.xyz;
    var stack: array<u32, SURFACE_MESH_STACK>;
    stack[0] = 0u;
    var top = 1u;
    var budget = SURFACE_MESH_BUDGET;
    while (top > 0u && budget > 0u) {
        budget -= 1u;
        top -= 1u;
        let node = surface_mesh_node(mesh, stack[top]);
        // O ponto mais baixo da caixa do nó na normal do plano.
        let center = 0.5 * (node.lo + node.hi);
        let half = 0.5 * (node.hi - node.lo);
        if (dot(n_local, center) - dot(abs(n_local), half) - d_local > margin) { continue; }
        if ((node.left & RAY_LEAF) != 0u) {
            for (var k = 0u; k < 3u; k++) {
                let v = (w * vec4f(surface_mesh_vertex(mesh, node.right, k), 1.0)).xyz;
                let gap = dot(plane.xyz, v) - plane.w - slack;
                if (gap <= margin) {
                    collision_manifold_add_distinct(&m, v - plane.xyz * gap, gap, 3u * node.right + k, 1e-4);
                }
            }
            continue;
        }
        if (top + 2u > SURFACE_MESH_STACK) { break; }
        stack[top] = node.left;
        stack[top + 1u] = node.right;
        top += 2u;
    }
    var a: CollisionWorldShape;
    a.kind = COLLISION_SHAPE_SURFACE;
    a.body = collision_shape_owner(ia);
    var b: CollisionWorldShape;
    b.kind = COLLISION_SHAPE_PLANE;
    b.body = NONE;
    collision_contacts_emit(ia, ib, a, b, &m);
}

// Os vértices (das quinas) e o ponto de cada aresta (quina) da malha A na caixa do campo de B, contra a distância de B:
// a normal é a de B ali (de B para A), a folga a de B menos as duas folgas.
fn collision_mesh_vs_surface(
    mesh: SurfaceMesh,
    pose_a: CollisionSurfacePose,
    pose_b: CollisionSurfacePose,
    field_b: u32,
    slack: f32,
    margin: f32,
    spots: ptr<function, array<vec3f, COLLISION_SURFACE_CANDIDATES>>,
    gaps: ptr<function, array<f32, COLLISION_SURFACE_CANDIDATES>>,
    normals: ptr<function, array<vec3f, COLLISION_SURFACE_CANDIDATES>>,
    features: ptr<function, array<u32, COLLISION_SURFACE_CANDIDATES>>,
    found: ptr<function, u32>,
    flip: bool,
) {
    // A caixa do campo de B (no espaço dele), alargada pela margem, no espaço da malha A.
    let blo = surface_field3(field_b, 0u) - vec3f(margin);
    let bhi = surface_field3(field_b, 4u) + vec3f(margin);
    var lo = vec3f(3.0e38);
    var hi = vec3f(-3.0e38);
    for (var c = 0u; c < 8u; c++) {
        let corner = vec3f(
            select(blo.x, bhi.x, (c & 1u) != 0u), select(blo.y, bhi.y, (c & 2u) != 0u), select(blo.z, bhi.z, (c & 4u) != 0u),
        );
        let local = (pose_a.to_local * (pose_b.to_frame * vec4f(corner, 1.0))).xyz;
        lo = min(lo, local);
        hi = max(hi, local);
    }
    let pick = surface_mesh_pick(mesh, lo, hi);
    for (var i = 0u; i < pick.count; i++) {
        let t = pick.triangles[i];
        let a0 = surface_mesh_vertex(mesh, t, 0u);
        let face = normalize(cross(surface_mesh_vertex(mesh, t, 1u) - a0, surface_mesh_vertex(mesh, t, 2u) - a0));
        var v: array<vec3f, 3>;
        var sharp: array<bool, 3>;
        for (var k = 0u; k < 3u; k++) {
            v[k] = (pose_a.to_frame * vec4f(surface_mesh_vertex(mesh, t, k), 1.0)).xyz;
            sharp[k] = collision_mesh_sharp(mesh, t, k, face);
        }
        for (var k = 0u; k < 3u; k++) {
            if (!sharp[k] && !sharp[(k + 2u) % 3u]) { continue; }
            let h = collision_surface_query(pose_b, v[k]);
            if (h.dist >= 1e30) { continue; }
            // Com `flip`, A e B trocam de lado no contato (a malha de B é a de cima na lista).
            let n = select(h.normal, -h.normal, flip);
            let spot = select(v[k] - h.normal * h.dist, v[k], flip);
            collision_surface_add(spots, gaps, normals, features, found, spot, h.dist - slack, n, 32u + k, margin);
        }
        for (var k = 0u; k < 3u; k++) {
            if (!sharp[k]) { continue; }
            let p0 = v[k];
            let e = v[(k + 1u) % 3u] - p0;
            let len2 = max(dot(e, e), 1e-20);
            var x = 0.5 * (p0 + v[(k + 1u) % 3u]);
            for (var s = 0u; s < COLLISION_MESH_EDGE_STEPS; s++) {
                let h = collision_surface_query(pose_b, x);
                if (h.dist >= 1e30) { break; }
                x = p0 + e * clamp(dot(x - h.normal * h.dist - p0, e) / len2, 0.0, 1.0);
            }
            let h = collision_surface_query(pose_b, x);
            if (h.dist >= 1e30) { continue; }
            let n = select(h.normal, -h.normal, flip);
            let spot = select(x - h.normal * h.dist, x, flip);
            collision_surface_add(spots, gaps, normals, features, found, spot, h.dist - slack, n, 35u + k, margin);
        }
    }
}

// O corpo de malha contra outra superfície (parada) ou outro corpo de malha: as feições de um contra a distância do
// outro, nos dois sentidos quando os dois têm triângulos. Uma invocação por par de superfícies; dois corpos de malha,
// uma vez (o de menor índice é A).
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_narrow_mesh_mesh_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let index = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let first_surface = collision_head(COLLISION_HEAD_TAIL_START);
    let surfaces = collision_head(COLLISION_HEAD_COUNT) - first_surface;
    if (surfaces == 0u || index >= surfaces * surfaces) { return; }
    let ia = first_surface + index / surfaces;
    let ib = first_surface + index % surfaces;
    if (ia == ib) { return; }
    let body_a = collision_moving_owner(ia);
    let body_b = collision_moving_owner(ib);
    if (body_a == NONE || (body_b != NONE && ib < ia)) { return; }
    if (collision_shape_owner(ia) == collision_shape_owner(ib) || !collision_pair_admits(ia, ib)) { return; }
    collider_time = collider_bodies[body_a].step_shift.w;
    let frame = collider_bodies[body_a].block.xyz;
    let field_a = surface_collider_first(collision_shape_word(ia, COLLISION_WORD_SLOT));
    let field_b = surface_collider_first(collision_shape_word(ib, COLLISION_WORD_SLOT));
    let pose_a = collision_surface_pose(ia, field_a, frame);
    let pose_b = collision_surface_pose(ib, field_b, frame);
    let slack = surface_collider_margin(field_a) + surface_collider_margin(field_b);
    var margin = collision_pair_margin(body_a, surface_field3(field_a, 0u), surface_field3(field_a, 4u))
        + collision_pairs.skin;
    if (body_b != NONE) {
        margin += collision_pair_margin(body_b, surface_field3(field_b, 0u), surface_field3(field_b, 4u));
    }
    var spots: array<vec3f, COLLISION_SURFACE_CANDIDATES>;
    var gaps: array<f32, COLLISION_SURFACE_CANDIDATES>;
    var normals: array<vec3f, COLLISION_SURFACE_CANDIDATES>;
    var features: array<u32, COLLISION_SURFACE_CANDIDATES>;
    var found = 0u;
    let mesh_a = surface_mesh(field_a);
    if (mesh_a.count > 0u) {
        collision_mesh_vs_surface(mesh_a, pose_a, pose_b, field_b, slack, margin, &spots, &gaps, &normals, &features, &found, false);
    }
    let mesh_b = surface_mesh(field_b);
    if (mesh_b.count > 0u) {
        collision_mesh_vs_surface(mesh_b, pose_b, pose_a, field_a, slack, margin, &spots, &gaps, &normals, &features, &found, true);
    }
    let emit = min(found, COLLISION_PAIR_CONTACTS);
    if (emit == 0u) { return; }
    let first = collision_contacts_reserve(emit);
    if (first == ATOMIC_ALLOC_FULL) { return; }
    var a: CollisionWorldShape;
    a.kind = COLLISION_SHAPE_SURFACE;
    a.body = collision_shape_owner(ia);
    var b: CollisionWorldShape;
    b.kind = COLLISION_SHAPE_SURFACE;
    b.body = collision_shape_owner(ib);
    for (var n = 0u; n < emit; n++) {
        var best = 0u;
        for (var k = 1u; k < found; k++) {
            if (gaps[k] < gaps[best]) { best = k; }
        }
        collision_contact_write(first, n, ia, ib, a, b, spots[best], normals[best], gaps[best], features[best], emit);
        gaps[best] = 3.0e38;
    }
}
