// GJK e EPA sobre a função de suporte (spec 046, R6): a distância entre duas formas convexas e os pontos mais próximos
// (GJK) e, quando se cobrem, a profundidade e a direção da penetração (EPA), com número fixo de iterações e politopo de
// tamanho fixo. A referência em 64 bits, com os mesmos passos, é `physics/reference/pairs.ts` (`gjk`, `epa`).
// Requer: `collision_world` (`CollisionWorldShape`, `collision_world_support`).

// Iterações do GJK e do EPA; vértices e faces do politopo do EPA.
const GJK_STEPS: u32 = 32u;
const EPA_STEPS: u32 = 32u;
const EPA_VERTICES: u32 = 40u;
const EPA_FACES: u32 = 64u;
// A folga, relativa ao alcance, com que o EPA dá a face por encostada na superfície da diferença.
const EPA_TOLERANCE: f32 = 1.0e-3;
// A altura do tetraedro inicial, em relação ao lado da maior face dele, abaixo da qual ele conta como sem volume.
const EPA_FLAT: f32 = 1.0e-3;
// Faces empatadas na menor distância conferidas ao fim, no máximo.
const EPA_TIES: u32 = 8u;

// Um vértice da diferença de Minkowski A − B, com os pontos de A e de B que o formam.
struct GjkVertex {
    w: vec3f,
    a: vec3f,
    b: vec3f,
}

fn gjk_support(a: CollisionWorldShape, b: CollisionWorldShape, dir: vec3f) -> GjkVertex {
    let pa = collision_world_support(a, dir);
    let pb = collision_world_support(b, -dir);
    return GjkVertex(pa - pb, pa, pb);
}

// O ponto de um simplex mais perto da origem: os pesos dos vértices e quais ficam (bits de `keep`).
struct GjkClosest {
    weights: vec4f,
    keep: u32,
}

// O ponto do triângulo (a, b, c) mais perto da origem, por regiões (Ericson, 5.1.5): os pesos de a, b e c.
fn gjk_triangle(a: vec3f, b: vec3f, c: vec3f) -> vec3f {
    let ab = b - a;
    let ac = c - a;
    let d1 = -dot(ab, a);
    let d2 = -dot(ac, a);
    if (d1 <= 0.0 && d2 <= 0.0) { return vec3f(1.0, 0.0, 0.0); }
    let d3 = -dot(ab, b);
    let d4 = -dot(ac, b);
    if (d3 >= 0.0 && d4 <= d3) { return vec3f(0.0, 1.0, 0.0); }
    let vc = d1 * d4 - d3 * d2;
    if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
        let v = d1 / (d1 - d3);
        return vec3f(1.0 - v, v, 0.0);
    }
    let d5 = -dot(ab, c);
    let d6 = -dot(ac, c);
    if (d6 >= 0.0 && d5 <= d6) { return vec3f(0.0, 0.0, 1.0); }
    let vb = d5 * d2 - d1 * d6;
    if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
        let w = d2 / (d2 - d6);
        return vec3f(1.0 - w, 0.0, w);
    }
    let va = d3 * d6 - d5 * d4;
    if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) {
        let w = (d4 - d3) / (d4 - d3 + (d5 - d6));
        return vec3f(0.0, 1.0 - w, w);
    }
    let denom = 1.0 / (va + vb + vc);
    return vec3f(va * denom, vb * denom, vc * denom);
}

// O ponto do simplex de `count` vértices mais perto da origem.
fn gjk_closest(w: array<vec3f, 4>, count: u32) -> GjkClosest {
    if (count == 1u) { return GjkClosest(vec4f(1.0, 0.0, 0.0, 0.0), 1u); }
    if (count == 2u) {
        let d = w[1] - w[0];
        let t = clamp(-dot(w[0], d) / max(dot(d, d), 1e-30), 0.0, 1.0);
        if (t <= 0.0) { return GjkClosest(vec4f(1.0, 0.0, 0.0, 0.0), 1u); }
        if (t >= 1.0) { return GjkClosest(vec4f(0.0, 1.0, 0.0, 0.0), 2u); }
        return GjkClosest(vec4f(1.0 - t, t, 0.0, 0.0), 3u);
    }
    if (count == 3u) {
        let u = gjk_triangle(w[0], w[1], w[2]);
        return GjkClosest(vec4f(u, 0.0), u32(u.x > 0.0) | (u32(u.y > 0.0) << 1u) | (u32(u.z > 0.0) << 2u));
    }
    // Tetraedro: fora de alguma face, o mais perto entre as faces que veem a origem; senão, dentro.
    let faces = array<vec4u, 4>(vec4u(0u, 1u, 2u, 3u), vec4u(0u, 3u, 1u, 2u), vec4u(0u, 2u, 3u, 1u), vec4u(1u, 3u, 2u, 0u));
    var best = GjkClosest(vec4f(0.25), 15u);
    var best2 = 3.0e38;
    for (var f = 0u; f < 4u; f++) {
        let i = faces[f].x;
        let j = faces[f].y;
        let k = faces[f].z;
        let n = cross(w[j] - w[i], w[k] - w[i]);
        let side = dot(n, w[faces[f].w] - w[i]);
        let origin = -dot(n, w[i]);
        // A origem do mesmo lado do quarto vértice: dentro, por esta face.
        if (side * origin >= 0.0 && abs(side) > 1e-30) { continue; }
        let u = gjk_triangle(w[i], w[j], w[k]);
        let p = w[i] * u.x + w[j] * u.y + w[k] * u.z;
        if (dot(p, p) < best2) {
            best2 = dot(p, p);
            var weights = vec4f(0.0);
            weights[i] = u.x;
            weights[j] = u.y;
            weights[k] = u.z;
            best = GjkClosest(weights, (u32(u.x > 0.0) << i) | (u32(u.y > 0.0) << j) | (u32(u.z > 0.0) << k));
        }
    }
    return best;
}

// O que o GJK devolve: a distância (0 com as formas se tocando ou se cobrindo), os pontos mais próximos e o simplex.
struct GjkResult {
    distance: f32,
    point_a: vec3f,
    point_b: vec3f,
    simplex: array<GjkVertex, 4>,
    count: u32,
    overlap: bool,
}

// A distância entre duas formas convexas e os pontos mais próximos.
fn gjk_distance(a: CollisionWorldShape, b: CollisionWorldShape) -> GjkResult {
    var out: GjkResult;
    var dir = a.pos - b.pos;
    if (dot(dir, dir) < 1e-18) { dir = vec3f(1.0, 0.0, 0.0); }
    out.simplex[0] = gjk_support(a, b, -dir);
    out.count = 1u;
    var closest = out.simplex[0].w;
    out.point_a = out.simplex[0].a;
    out.point_b = out.simplex[0].b;
    // A escala das formas: a origem está "sobre" o simplex a menos do arredondamento de f32 dela.
    let scale = max(length(closest), max(length(a.dims.xyz), length(b.dims.xyz)));
    let touch = 1e-6 * scale;
    for (var step = 0u; step < GJK_STEPS; step++) {
        let d2 = dot(closest, closest);
        if (d2 < touch * touch) {
            out.distance = 0.0;
            out.overlap = true;
            return out;
        }
        let v = gjk_support(a, b, -closest);
        // O ponto novo não chega mais perto da origem: a distância convergiu.
        if (d2 - dot(v.w, closest) <= 1e-6 * d2 + touch * touch) { break; }
        out.simplex[out.count] = v;
        out.count += 1u;
        var w: array<vec3f, 4>;
        for (var i = 0u; i < out.count; i++) { w[i] = out.simplex[i].w; }
        let r = gjk_closest(w, out.count);
        if (r.keep == 15u) {
            out.distance = 0.0;
            out.overlap = true;
            return out;
        }
        var kept: array<GjkVertex, 4>;
        var size = 0u;
        closest = vec3f(0.0);
        out.point_a = vec3f(0.0);
        out.point_b = vec3f(0.0);
        for (var i = 0u; i < out.count; i++) {
            if ((r.keep & (1u << i)) == 0u) { continue; }
            kept[size] = out.simplex[i];
            size += 1u;
            closest += out.simplex[i].w * r.weights[i];
            out.point_a += out.simplex[i].a * r.weights[i];
            out.point_b += out.simplex[i].b * r.weights[i];
        }
        out.simplex = kept;
        out.count = size;
    }
    out.distance = length(closest);
    out.overlap = out.distance < touch;
    return out;
}

// O que o EPA devolve: a profundidade, a normal (de B para A) e os pontos de A e de B.
struct EpaResult {
    depth: f32,
    normal: vec3f,
    point_a: vec3f,
    point_b: vec3f,
}

// A face (i, j, k) do politopo: a normal unitária (pela ordem dos vértices) e a distância da origem ao plano dela.
struct EpaFace {
    v: vec3u,
    normal: vec3f,
    distance: f32,
    valid: bool,
}

fn epa_face(w: ptr<function, array<vec3f, EPA_VERTICES>>, i: u32, j: u32, k: u32) -> EpaFace {
    let n = cross((*w)[j] - (*w)[i], (*w)[k] - (*w)[i]);
    let l = length(n);
    if (l <= 1e-30) { return EpaFace(vec3u(i, j, k), vec3f(0.0, 1.0, 0.0), 0.0, false); }
    let normal = n / l;
    return EpaFace(vec3u(i, j, k), normal, dot(normal, (*w)[i]), true);
}

// As formas só se tocam (o politopo não tem volume): a direção dos centros.
fn epa_touching(a: CollisionWorldShape, b: CollisionWorldShape) -> EpaResult {
    let d = a.pos - b.pos;
    let n = select(vec3f(0.0, 1.0, 0.0), normalize(d), dot(d, d) > 1e-18);
    let pa = collision_world_support(a, -n);
    return EpaResult(0.0, n, pa, pa);
}

// A penetração de duas formas que se cobrem, a partir do simplex final do GJK. O simplex vira um tetraedro com a
// origem dentro ou sobre uma face, de faces viradas para fora pela ordem dos vértices; a cada passo, a face mais
// perto da origem cresce até o ponto de apoio na direção dela (as faces que o ponto vê saem e o horizonte delas fecha
// com ele). Se o ponto novo cai sobre faces coplanares e o horizonte não fecha, o politopo fica como estava.
fn epa_penetration(a: CollisionWorldShape, b: CollisionWorldShape, start: GjkResult) -> EpaResult {
    var w: array<vec3f, EPA_VERTICES>;
    var pa: array<vec3f, EPA_VERTICES>;
    var pb: array<vec3f, EPA_VERTICES>;
    var count = start.count;
    for (var i = 0u; i < count; i++) {
        w[i] = start.simplex[i].w;
        pa[i] = start.simplex[i].a;
        pb[i] = start.simplex[i].b;
    }
    if (count == 4u) {
        // O tetraedro sem volume (os quatro pontos numa face plana da diferença — duas faces que se tocam): as faces
        // dele não têm lado de fora confiável. Fica o triângulo de maior área, e o quarto ponto vem do apoio do lado em
        // que há volume, abaixo.
        var omit = 3u;
        var widest = -1.0;
        var height = 0.0;
        for (var o = 0u; o < 4u; o++) {
            let i = (o + 1u) % 4u;
            let j = (o + 2u) % 4u;
            let k = (o + 3u) % 4u;
            let n = cross(w[j] - w[i], w[k] - w[i]);
            let area = length(n);
            if (area > widest) {
                widest = area;
                omit = o;
                height = abs(dot(n, w[o] - w[i])) / max(area, 1e-30);
            }
        }
        if (height <= EPA_FLAT * sqrt(max(widest, 0.0))) {
            for (var i = omit; i < 3u; i++) {
                w[i] = w[i + 1u];
                pa[i] = pa[i + 1u];
                pb[i] = pb[i + 1u];
            }
            count = 3u;
        }
    }
    if (count == 1u) { return epa_touching(a, b); }
    if (count == 2u) {
        // Os dois pontos são o mesmo: as formas só se tocam.
        if (dot(w[1] - w[0], w[1] - w[0]) <= 1e-24) { return epa_touching(a, b); }
        // Ao segmento junta-se o ponto de apoio, em volta dele, que faz o maior triângulo.
        let d = normalize(w[1] - w[0]);
        let helper = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(d.x) < 0.57);
        let u = normalize(cross(d, helper));
        let v = cross(d, u);
        var best = gjk_support(a, b, u);
        var area = 0.0;
        for (var k = 0u; k < 6u; k++) {
            let angle = f32(k) * 1.0471975512;
            let candidate = gjk_support(a, b, u * cos(angle) + v * sin(angle));
            let size = length(cross(d, candidate.w - w[0]));
            if (size > area) {
                area = size;
                best = candidate;
            }
        }
        w[2] = best.w;
        pa[2] = best.a;
        pb[2] = best.b;
        count = 3u;
    }
    if (count == 3u) {
        // Ao triângulo, o ponto de apoio do lado em que há volume.
        let n = cross(w[1] - w[0], w[2] - w[0]);
        // Os três pontos numa reta: não há lado em que procurar volume.
        if (dot(n, n) <= 1e-24) { return epa_touching(a, b); }
        let up = gjk_support(a, b, n);
        let down = gjk_support(a, b, -n);
        var pick = down;
        if (abs(dot(n, up.w - w[0])) >= abs(dot(n, down.w - w[0]))) { pick = up; }
        w[3] = pick.w;
        pa[3] = pick.a;
        pb[3] = pick.b;
        count = 4u;
    }
    // As faces do tetraedro viradas para fora: o quarto vértice fica atrás de cada uma.
    var faces: array<EpaFace, EPA_FACES>;
    var size = 0u;
    let start_faces = array<vec4u, 4>(vec4u(0u, 1u, 2u, 3u), vec4u(0u, 3u, 1u, 2u), vec4u(0u, 2u, 3u, 1u), vec4u(1u, 3u, 2u, 0u));
    for (var f = 0u; f < 4u; f++) {
        let s = start_faces[f];
        var face = epa_face(&w, s.x, s.y, s.z);
        if (!face.valid) { continue; }
        let behind = dot(face.normal, w[s.w] - w[s.x]);
        if (abs(behind) <= 1e-12) { continue; }
        if (behind > 0.0) { face = epa_face(&w, s.x, s.z, s.y); }
        faces[size] = face;
        size += 1u;
    }
    if (size < 4u) { return epa_touching(a, b); }
    var closest = 0u;
    for (var step = 0u; step < EPA_STEPS; step++) {
        closest = 0u;
        for (var f = 1u; f < size; f++) {
            if (faces[f].distance < faces[closest].distance) { closest = f; }
        }
        let face = faces[closest];
        let v = gjk_support(a, b, face.normal);
        let reach = dot(v.w, face.normal);
        // A face já está na superfície da diferença, ou o politopo está cheio.
        if (reach - face.distance <= EPA_TOLERANCE * reach + 1e-7) { break; }
        if (size + 2u > EPA_FACES || count >= EPA_VERTICES) { break; }
        // As faces que o ponto novo vê e o horizonte delas: as arestas sem a contrária entre as vistas.
        var edges: array<vec2u, EPA_FACES>;
        var edge_count = 0u;
        var next: array<EpaFace, EPA_FACES>;
        var next_size = 0u;
        var sound = true;
        for (var f = 0u; f < size; f++) {
            if (dot(faces[f].normal, v.w - w[faces[f].v.x]) <= 0.0) {
                next[next_size] = faces[f];
                next_size += 1u;
                continue;
            }
            for (var k = 0u; k < 3u; k++) {
                let p = faces[f].v[k];
                let q = faces[f].v[(k + 1u) % 3u];
                var cancelled = false;
                for (var e = 0u; e < edge_count; e++) {
                    if (edges[e].x == q && edges[e].y == p) {
                        edge_count -= 1u;
                        edges[e] = edges[edge_count];
                        cancelled = true;
                        break;
                    }
                }
                if (cancelled) { continue; }
                if (edge_count >= EPA_FACES) {
                    sound = false;
                    break;
                }
                edges[edge_count] = vec2u(p, q);
                edge_count += 1u;
            }
        }
        w[count] = v.w;
        pa[count] = v.a;
        pb[count] = v.b;
        for (var e = 0u; e < edge_count && sound; e++) {
            let face_new = epa_face(&w, edges[e].x, edges[e].y, count);
            // Sem área, ou com a origem do lado de fora: o horizonte não fechou.
            if (!face_new.valid || face_new.distance < -1e-7 || next_size >= EPA_FACES) {
                sound = false;
                break;
            }
            next[next_size] = face_new;
            next_size += 1u;
        }
        if (!sound || next_size < 4u) { break; }
        faces = next;
        size = next_size;
        count += 1u;
    }
    // A face mais próxima do politopo final. Com uma forma de face plana, várias faces do politopo ficam no mesmo plano
    // (à mesma distância): entre as que empatam e estão na superfície da diferença (o ponto de apoio na direção delas
    // não vai além), vale a que contém a projeção da origem — a de ponto mais próximo (preso ao triângulo) mais perto.
    // Os pontos do par saem dos pesos dos três vértices dela. A profundidade é o alcance da diferença na direção da
    // face: igual à distância dela na superfície, e a translação que de fato separa as formas quando o orçamento acabou
    // antes (a distância da face, ainda por dentro, ficaria aquém).
    var nearest = 0u;
    for (var f = 1u; f < size; f++) {
        if (faces[f].distance < faces[nearest].distance) { nearest = f; }
    }
    let floor_distance = faces[nearest].distance;
    closest = nearest;
    var depth = dot(gjk_support(a, b, faces[nearest].normal).w, faces[nearest].normal);
    var least = 3.0e38;
    var tried = 0u;
    var settled = false;
    for (var f = 0u; f < size; f++) {
        if (faces[f].distance > floor_distance + EPA_TOLERANCE * abs(floor_distance) + 1e-7) { continue; }
        if (tried >= EPA_TIES) { break; }
        tried += 1u;
        let out = faces[f].normal;
        let reach = dot(gjk_support(a, b, out).w, out);
        if (reach - faces[f].distance > EPA_TOLERANCE * reach + 1e-7) { continue; }
        let v = faces[f].v;
        let u = gjk_triangle(w[v.x], w[v.y], w[v.z]);
        let at = w[v.x] * u.x + w[v.y] * u.y + w[v.z] * u.z;
        let far = dot(at, at);
        if (far >= least) { continue; }
        least = far;
        closest = f;
        depth = reach;
        settled = true;
    }
    if (!settled) {
        // O orçamento acabou com o politopo ainda por dentro (uma forma curva): nenhuma face próxima está na
        // superfície. Vale a direção de menor alcance entre as faces — a menor translação que se sabe que separa.
        for (var f = 0u; f < size; f++) {
            let out = faces[f].normal;
            let reach = dot(gjk_support(a, b, out).w, out);
            if (reach < depth) {
                depth = reach;
                closest = f;
            }
        }
    }
    let v = faces[closest].v;
    let u = gjk_triangle(w[v.x], w[v.y], w[v.z]);
    let point_a = pa[v.x] * u.x + pa[v.y] * u.y + pa[v.z] * u.z;
    let point_b = pb[v.x] * u.x + pb[v.y] * u.y + pb[v.z] * u.z;
    return EpaResult(max(depth, faces[closest].distance), -faces[closest].normal, point_a, point_b);
}
