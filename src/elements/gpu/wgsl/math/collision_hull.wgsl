// O casco convexo (spec 046, R2): a distância com sinal de um ponto, a direção para fora e a função de suporte, sobre a
// arena de cascos da cena de colisão (`hullArena.ts`: o cabeçalho, os vértices, as faces com o contorno, as arestas).
// O ponto e a direção vêm no referencial do casco (os vértices são relativos ao centro da caixa dele).
// Requer: `collision_hulls` (`array<u32>`), `collider_hit` (`ColliderHit`).

// O teto dos laços sobre um casco (o do colisor: `HULL_MAX_VERTICES`, `HULL_MAX_FACES`, `HULL_MAX_LOOP`).
const COLLISION_HULL_VERTICES: u32 = 64u;
const COLLISION_HULL_FACES: u32 = 128u;
const COLLISION_HULL_LOOP: u32 = 32u;

const COLLISION_HULL_VERTEX_WORDS: u32 = 4u;
const COLLISION_HULL_FACE_WORDS: u32 = 6u;

fn collision_hull_vec(at: u32) -> vec3f {
    return bitcast<vec3f>(vec3u(collision_hulls[at], collision_hulls[at + 1u], collision_hulls[at + 2u]));
}

fn collision_hull_vertex(hull: u32, i: u32) -> vec3f {
    return collision_hull_vec(collision_hulls[hull + 3u] + i * COLLISION_HULL_VERTEX_WORDS);
}

// O ponto mais perto de `q` (já no plano da face) no contorno convexo da face que começa em `face`.
fn collision_hull_face_point(hull: u32, face: u32, n: vec3f, q: vec3f) -> vec3f {
    let loops = collision_hulls[hull + 6u] + collision_hulls[face + 4u];
    let sides = min(collision_hulls[face + 5u], COLLISION_HULL_LOOP);
    var best = q;
    var best2 = 3.0e38;
    var a = collision_hull_vertex(hull, collision_hulls[loops + sides - 1u]);
    for (var k = 0u; k < sides; k++) {
        let b = collision_hull_vertex(hull, collision_hulls[loops + k]);
        let ab = b - a;
        // Fora deste lado (o contorno vai no sentido anti-horário vista de fora): o ponto mais perto do lado.
        if (dot(q - a, cross(ab, n)) > 0.0) {
            let c = a + ab * clamp(dot(q - a, ab) / max(dot(ab, ab), 1e-30), 0.0, 1.0);
            let d2 = dot(q - c, q - c);
            if (d2 < best2) {
                best2 = d2;
                best = c;
            }
        }
        a = b;
    }
    return best;
}

// A distância com sinal de `p` ao casco `hull` alargado de `round`, e a direção para fora. Dentro, a da face mais
// próxima; fora, a do ponto mais perto do casco (numa face, numa aresta ou num vértice) para o ponto.
fn collision_hull_distance(hull: u32, round: f32, p: vec3f) -> ColliderHit {
    let faces = min(collision_hulls[hull + 1u], COLLISION_HULL_FACES);
    let first = collision_hulls[hull + 4u];
    var inside = -3.0e38;
    var inside_n = vec3f(0.0, 1.0, 0.0);
    var outside2 = 3.0e38;
    var nearest = p;
    for (var f = 0u; f < faces; f++) {
        let face = first + f * COLLISION_HULL_FACE_WORDS;
        let n = collision_hull_vec(face);
        let d = dot(n, p) - bitcast<f32>(collision_hulls[face + 3u]);
        if (d > inside) {
            inside = d;
            inside_n = n;
        }
        if (d > 0.0) {
            let c = collision_hull_face_point(hull, face, n, p - d * n);
            let d2 = dot(p - c, p - c);
            if (d2 < outside2) {
                outside2 = d2;
                nearest = c;
            }
        }
    }
    if (inside <= 0.0) { return ColliderHit(inside - round, inside_n); }
    let dist = sqrt(outside2);
    return ColliderHit(dist - round, select(inside_n, (p - nearest) / dist, dist > 1e-8));
}

// O ponto do casco alargado de `round` mais distante na direção `dir` (não nula).
fn collision_hull_support(hull: u32, round: f32, dir: vec3f) -> vec3f {
    let count = min(collision_hulls[hull], COLLISION_HULL_VERTICES);
    var best = collision_hull_vertex(hull, 0u);
    var reach = dot(best, dir);
    for (var i = 1u; i < count; i++) {
        let v = collision_hull_vertex(hull, i);
        let r = dot(v, dir);
        if (r > reach) {
            reach = r;
            best = v;
        }
    }
    return best + round * normalize(dir);
}
