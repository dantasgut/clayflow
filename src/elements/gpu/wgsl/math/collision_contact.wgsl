// O registro de contato da fase estreita (spec 046, R7): só geometria — o ponto (na superfície de B, no referencial do
// bloco do corpo A), a profundidade (positiva com penetração), a normal (de B para A), a feição, as duas formas e os
// dois corpos, e quantos contatos o par tem. A fase estreita grava também quantos contatos cada corpo tem no subpasso.
// A linha do solve (os impulsos, as diagonais, a restituição, o peso) é do solver, no mesmo índice.
//
// O contato existe se as formas se penetram, ou se vão se penetrar no subpasso (a folga mais a velocidade relativa na
// normal vezes a duração dele), com a previsão ligada.
// Requer: `collision_world`, `atomic_alloc`, `collision_pairs` (os parâmetros), `collision_contacts`,
// `collision_contact_counter`, `collision_contact_bodies`, `time`.

// Contatos de um par, no máximo.
const COLLISION_PAIR_CONTACTS: u32 = 4u;

// Um candidato a contato de um par: o ponto em B, a folga (negativa com penetração) e a feição.
struct CollisionCandidate {
    point: vec3f,
    gap: f32,
    feature: u32,
}

// Candidatos de um par, no máximo (o contorno recortado de uma face).
const COLLISION_CANDIDATES: u32 = 16u;

// Os candidatos de um par, com a normal comum (de B para A).
struct CollisionManifold {
    points: array<CollisionCandidate, COLLISION_CANDIDATES>,
    count: u32,
    normal: vec3f,
}

fn collision_manifold_add(m: ptr<function, CollisionManifold>, point: vec3f, gap: f32, feature: u32) {
    if ((*m).count >= COLLISION_CANDIDATES) { return; }
    (*m).points[(*m).count] = CollisionCandidate(point, gap, feature);
    (*m).count += 1u;
}

// Junta o candidato se ele não repete um já tomado (a menos de `size` de outro).
fn collision_manifold_add_distinct(
    m: ptr<function, CollisionManifold>, point: vec3f, gap: f32, feature: u32, size: f32,
) {
    for (var k = 0u; k < (*m).count; k++) {
        let d = (*m).points[k].point - point;
        if (dot(d, d) < size * size) { return; }
    }
    collision_manifold_add(m, point, gap, feature);
}

// Reduz os candidatos a quatro: o mais fundo; o mais distante dele; o que faz o maior triângulo com os dois, de um lado
// e do outro (a ordem da referência, `reduceManifold`).
fn collision_manifold_reduce(m: ptr<function, CollisionManifold>) {
    let count = (*m).count;
    if (count <= COLLISION_PAIR_CONTACTS) { return; }
    let n = (*m).normal;
    var first = 0u;
    for (var k = 1u; k < count; k++) {
        if ((*m).points[k].gap < (*m).points[first].gap) { first = k; }
    }
    let p0 = (*m).points[first].point;
    var second = 0u;
    var far = -1.0;
    for (var k = 0u; k < count; k++) {
        let d = (*m).points[k].point - p0;
        if (dot(d, d) > far) {
            far = dot(d, d);
            second = k;
        }
    }
    let p1 = (*m).points[second].point;
    var third = 0u;
    var fourth = 0u;
    var most = -3.0e38;
    var least = 3.0e38;
    for (var k = 0u; k < count; k++) {
        let p = (*m).points[k].point;
        let area = dot(cross(p0 - p, p1 - p), n);
        if (area > most) {
            most = area;
            third = k;
        }
        if (area < least) {
            least = area;
            fourth = k;
        }
    }
    var kept: array<CollisionCandidate, COLLISION_CANDIDATES>;
    var size = 0u;
    let picks = array<u32, 4>(first, second, third, fourth);
    for (var i = 0u; i < 4u; i++) {
        var fresh = true;
        for (var j = 0u; j < i; j++) {
            if (picks[j] == picks[i]) { fresh = false; }
        }
        if (fresh) {
            kept[size] = (*m).points[picks[i]];
            size += 1u;
        }
    }
    (*m).points = kept;
    (*m).count = size;
}

// A folga `gap` entre as formas no ponto `p`, com a normal `n` (de B para A), dá contato neste subpasso?
fn collision_contact_exists(a: CollisionWorldShape, b: CollisionWorldShape, p: vec3f, n: vec3f, gap: f32) -> bool {
    if (gap < 0.0) { return true; }
    if (collision_pairs.predictive == 0u) { return false; }
    let closing = dot(collision_world_velocity(a, p) - collision_world_velocity(b, p), n);
    return gap + closing * time_substep_dt(collision_pairs.substeps) < 0.0;
}

// A chave do par de formas (para a partida a quente do solver): as duas formas misturadas em 32 bits.
fn collision_pair_key(a: u32, b: u32) -> u32 {
    var h = a * 0x9E3779B1u + b;
    h ^= h >> 15u;
    h *= 0x85EBCA77u;
    h ^= h >> 13u;
    return h;
}

// Grava um contato do par (formas `ia` e `ib`) e conta-o nos corpos que se movem; falso com a lista cheia.
fn collision_contact_write(
    ia: u32, ib: u32, a: CollisionWorldShape, b: CollisionWorldShape,
    point: vec3f, normal: vec3f, gap: f32, feature: u32, count: u32,
) -> bool {
    let at = atomic_alloc(&collision_contact_counter, collision_pairs.max_contacts);
    if (at == ATOMIC_ALLOC_FULL) { return false; }
    atomicAdd(&collision_contact_bodies[a.body], 1u);
    if (b.body != NONE && collider_bodies[b.body].pos.w > 0.0) { atomicAdd(&collision_contact_bodies[b.body], 1u); }
    collision_contacts[at] = CollisionContact(
        point, -gap, normal, feature, ia, ib, a.body, b.body, count, collision_pair_key(ia, ib), 0u, 0u,
    );
    return true;
}

// Grava os contatos do par (formas `ia` e `ib`): os candidatos que dão contato neste subpasso, reduzidos a quatro,
// cada um com a contagem do par.
fn collision_contacts_emit(
    ia: u32, ib: u32, a: CollisionWorldShape, b: CollisionWorldShape, m: ptr<function, CollisionManifold>,
) {
    var kept: CollisionManifold;
    kept.normal = (*m).normal;
    kept.count = 0u;
    for (var k = 0u; k < (*m).count; k++) {
        let c = (*m).points[k];
        if (collision_contact_exists(a, b, c.point, kept.normal, c.gap)) {
            collision_manifold_add(&kept, c.point, c.gap, c.feature);
        }
    }
    collision_manifold_reduce(&kept);
    for (var k = 0u; k < kept.count; k++) {
        let c = kept.points[k];
        if (!collision_contact_write(ia, ib, a, b, c.point, kept.normal, c.gap, c.feature, kept.count)) { return; }
    }
}
