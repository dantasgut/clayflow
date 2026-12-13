// O registro de contato da fase estreita (spec 046, R7): só geometria — o ponto (na superfície de B, no referencial do
// bloco do corpo A), a profundidade (positiva com penetração), a normal (de B para A), a feição, as duas formas e os
// dois corpos, quantos contatos o par tem e o começo do bloco do par (os contatos de um par ficam seguidos na lista).
// A fase estreita grava também quantos contatos cada corpo tem. A linha do solve (os impulsos, as massas, o atrito do
// par) é do solver, no mesmo índice.
//
// O contato existe se as formas se penetram, ou — com o contato previsto — se estão a menos da margem do par (o quanto
// podem se aproximar no intervalo entre duas procuras): o solver deixa as formas se aproximarem só até se tocarem.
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

// O candidato de folga `gap` vira contato? Com penetração, sempre. Com folga, só com o contato previsto ligado: os
// candidatos chegam aqui já dentro da margem do par (o quanto as formas podem se aproximar no passo), e o solver deixa
// as formas se aproximarem só até se tocarem — o contato existe antes do toque e não some quando o corpo pousa.
fn collision_contact_exists(gap: f32) -> bool {
    return gap < 0.0 || collision_pairs.predictive != 0u;
}

// A chave do par de formas (para a partida a quente do solver): as duas formas misturadas em 32 bits.
fn collision_pair_key(a: u32, b: u32) -> u32 {
    var h = a * 0x9E3779B1u + b;
    h ^= h >> 15u;
    h *= 0x85EBCA77u;
    h ^= h >> 13u;
    return h;
}

// Reserva `count` posições seguidas da lista de contatos para os contatos de um par (um bloco: o solver resolve os
// contatos de um par juntos); `ATOMIC_ALLOC_FULL` com a lista cheia (o pedido é contado como excedente e desfeito: a
// contagem só inclui blocos inteiros).
fn collision_contacts_reserve(count: u32) -> u32 {
    let first = atomicAdd(&collision_contact_counter.count, count);
    if (first + count > collision_pairs.max_contacts) {
        atomicSub(&collision_contact_counter.count, count);
        atomicAdd(&collision_contact_counter.overflow, count);
        return ATOMIC_ALLOC_FULL;
    }
    return first;
}

// Grava o contato `k` do bloco que começa em `first` (do par das formas `ia` e `ib`, com `count` contatos) e conta-o
// nos corpos que se movem.
fn collision_contact_write(
    first: u32, k: u32, ia: u32, ib: u32, a: CollisionWorldShape, b: CollisionWorldShape,
    point: vec3f, normal: vec3f, gap: f32, feature: u32, count: u32,
) {
    atomicAdd(&collision_contact_bodies[a.body], 1u);
    if (b.body != NONE && collider_bodies[b.body].pos.w > 0.0) { atomicAdd(&collision_contact_bodies[b.body], 1u); }
    collision_contacts[first + k] = CollisionContact(
        point, -gap, normal, feature, ia, ib, a.body, b.body, count, collision_pair_key(ia, ib), first, 0u,
    );
}

// Grava os contatos do par (formas `ia` e `ib`): os candidatos que dão contato, reduzidos a quatro, num bloco da
// lista, cada um com a contagem do par e o começo do bloco.
fn collision_contacts_emit(
    ia: u32, ib: u32, a: CollisionWorldShape, b: CollisionWorldShape, m: ptr<function, CollisionManifold>,
) {
    var kept: CollisionManifold;
    kept.normal = (*m).normal;
    kept.count = 0u;
    // A normal tem de ser unitária e os candidatos, finitos: um teste que degenerou não vira contato.
    if (!(abs(dot(kept.normal, kept.normal) - 1.0) < 1e-3)) { return; }
    for (var k = 0u; k < (*m).count; k++) {
        let c = (*m).points[k];
        if (!(abs(c.gap) < 1e6) || !(dot(c.point, c.point) < 1e18)) { continue; }
        if (collision_contact_exists(c.gap)) {
            collision_manifold_add(&kept, c.point, c.gap, c.feature);
        }
    }
    collision_manifold_reduce(&kept);
    if (kept.count == 0u) { return; }
    let first = collision_contacts_reserve(kept.count);
    if (first == ATOMIC_ALLOC_FULL) { return; }
    for (var k = 0u; k < kept.count; k++) {
        let c = kept.points[k];
        collision_contact_write(first, k, ia, ib, a, b, c.point, kept.normal, c.gap, c.feature, kept.count);
    }
}
