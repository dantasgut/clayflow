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
    // A cópia da superfície animada do passo: o tempo do fim do passo, que a predição do corpo deixou em `step_shift.w`.
    collider_time = collider_bodies[collision_shape_owner(ia)].step_shift.w;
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
    // Os candidatos: o ponto na superfície, a normal (de B para A), a folga e a feição.
    var spots: array<vec3f, COLLISION_SURFACE_CANDIDATES>;
    var gaps: array<f32, COLLISION_SURFACE_CANDIDATES>;
    var normals: array<vec3f, COLLISION_SURFACE_CANDIDATES>;
    var features: array<u32, COLLISION_SURFACE_CANDIDATES>;
    var found = 0u;
    // A distância e a normal do campo em cada ponto da forma (a superfície está no mundo absoluto, spec 044: o ponto do
    // bloco do corpo levado a ele, em f32); os que dão contato neste intervalo.
    for (var k = 0u; k < count; k++) {
        let hit = collider_hit_surface(field, block_absolute(block, points[k].xyz));
        if (hit.dist >= 1e30) { continue; }
        let gap = hit.dist - slack - points[k].w;
        // Só os pontos a menos da margem de movimento da forma no passo.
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
        collision_mesh_features(mesh, field, ia, a, block, slack, margin, &spots, &gaps, &normals, &features, &found);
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
        collision_contact_write(first, n, ia, ib, a, b, spots[best], normals[best], gaps[best], features[best], emit);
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

// Os vértices e as arestas dos triângulos da malha na caixa da forma `a` (no bloco `block`), contra a distância dela:
// o contato no ponto da malha, com a normal contrária à da forma ali (de B para A) e a folga da forma menos a da malha.
fn collision_mesh_features(
    mesh: SurfaceMesh,
    field: u32,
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
    let world = surface_mesh_world(field);
    let inv = mat4x4f(
        vec4f(surface_field3(field, 8u), 0.0), vec4f(surface_field3(field, 12u), 0.0),
        vec4f(surface_field3(field, 16u), 0.0), vec4f(surface_field3(field, 20u), 1.0),
    );
    let origin = vec3f(block) * BLOCK_SIZE;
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
        let local = (inv * vec4f(block_absolute(shape_block, corner), 1.0)).xyz;
        lo = min(lo, local);
        hi = max(hi, local);
    }
    let pick = surface_mesh_pick(mesh, lo, hi);
    // A matriz normal da malha (local → mundo) e a volta (mundo → local), para levar a normal ao cone da feição.
    let to_world = mat3x3f(surface_field3(field, 24u), surface_field3(field, 28u), surface_field3(field, 32u));
    let to_local = world;
    for (var i = 0u; i < pick.count; i++) {
        let t = pick.triangles[i];
        var v: array<vec3f, 3>;
        for (var k = 0u; k < 3u; k++) {
            v[k] = (world * vec4f(surface_mesh_vertex(mesh, t, k), 1.0)).xyz - origin;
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
