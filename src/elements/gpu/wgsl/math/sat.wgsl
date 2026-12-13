// Eixos separadores entre dois poliedros (spec 046, R6; Gregorius, GDC 2013): as normais das faces dos dois e os
// produtos das arestas que formam face na soma de Minkowski; a feição vencedora; por face, a face incidente recortada
// pelos lados da de referência; por aresta contra aresta, o par de pontos mais próximos. Os poliedros são a caixa
// (oito cantos, seis faces, doze arestas, pela ordem de `BOX_FACES` e `BOX_EDGES` da referência) e o casco (da arena de
// cascos), sem arredondamento, no mundo. A referência em 64 bits é `physics/reference/pairs.ts` (`satAxis`,
// `polyhedraPair`).
// Requer: `collision_world`, `collision_hull`, `collision_contact` (os candidatos).

// Folga a favor da face sobre a aresta e da face de A sobre a de B (a feição não troca por arredondamento).
const SAT_FACE_BIAS: f32 = 1.0e-4;
// Seno do ângulo abaixo do qual duas arestas contam como paralelas e o produto delas não é eixo: a direção dele não é
// confiável, e a separação entre arestas quase paralelas é a de uma face.
const SAT_PARALLEL: f32 = 5.0e-3;
// Com penetração, a fração da profundidade pela qual a aresta tem de vencer a face, e a face de B a de A.
const SAT_EDGE_RELATIVE: f32 = 0.1;
const SAT_FACE_RELATIVE: f32 = 0.02;
// Pontos de um contorno recortado, no máximo.
const SAT_CLIP_POINTS: u32 = 16u;

const SAT_HULL_EDGE_WORDS: u32 = 4u;

fn sat_vertex_count(s: CollisionWorldShape) -> u32 {
    if (s.kind == COLLISION_SHAPE_CONVEX) { return min(collision_hulls[s.hull], COLLISION_HULL_VERTICES); }
    return 8u;
}

fn sat_face_count(s: CollisionWorldShape) -> u32 {
    if (s.kind == COLLISION_SHAPE_CONVEX) { return min(collision_hulls[s.hull + 1u], COLLISION_HULL_FACES); }
    return 6u;
}

fn sat_edge_count(s: CollisionWorldShape) -> u32 {
    if (s.kind == COLLISION_SHAPE_CONVEX) { return collision_hulls[s.hull + 2u]; }
    return 12u;
}

// O vértice `i` no mundo. Na caixa, o canto `i` tem os sinais dos bits x, y, z.
fn sat_vertex(s: CollisionWorldShape, i: u32) -> vec3f {
    var local: vec3f;
    if (s.kind == COLLISION_SHAPE_CONVEX) {
        local = collision_hull_vertex(s.hull, i);
    } else {
        local = select(-s.dims.xyz, s.dims.xyz, vec3<bool>((i & 1u) != 0u, (i & 2u) != 0u, (i & 4u) != 0u));
    }
    return s.pos + quat_rotate_vec(s.rot, local);
}

// O plano da face `f` no mundo: a normal (para fora) em `xyz` e o deslocamento em `w`.
fn sat_face_plane(s: CollisionWorldShape, f: u32) -> vec4f {
    var local: vec3f;
    var offset: f32;
    if (s.kind == COLLISION_SHAPE_CONVEX) {
        let at = collision_hulls[s.hull + 4u] + f * COLLISION_HULL_FACE_WORDS;
        local = collision_hull_vec(at);
        offset = bitcast<f32>(collision_hulls[at + 3u]);
    } else {
        // As faces da caixa: −x, +x, −y, +y, −z, +z.
        let axis = f / 2u;
        local = vec3f(0.0);
        local[axis] = select(-1.0, 1.0, (f & 1u) != 0u);
        offset = s.dims[axis];
    }
    let n = quat_rotate_vec(s.rot, local);
    return vec4f(n, offset + dot(n, s.pos));
}

fn sat_face_sides(s: CollisionWorldShape, f: u32) -> u32 {
    if (s.kind == COLLISION_SHAPE_CONVEX) {
        return min(collision_hulls[collision_hulls[s.hull + 4u] + f * COLLISION_HULL_FACE_WORDS + 5u], COLLISION_HULL_LOOP);
    }
    return 4u;
}

// O vértice `k` do contorno da face `f` (em volta, anti-horário vista de fora).
fn sat_face_vertex(s: CollisionWorldShape, f: u32, k: u32) -> u32 {
    if (s.kind == COLLISION_SHAPE_CONVEX) {
        let face = collision_hulls[s.hull + 4u] + f * COLLISION_HULL_FACE_WORDS;
        return collision_hulls[collision_hulls[s.hull + 6u] + collision_hulls[face + 4u] + k];
    }
    let loops = array<vec4u, 6>(
        vec4u(0u, 4u, 6u, 2u), vec4u(1u, 3u, 7u, 5u), vec4u(0u, 1u, 5u, 4u),
        vec4u(2u, 6u, 7u, 3u), vec4u(0u, 2u, 3u, 1u), vec4u(4u, 5u, 7u, 6u),
    );
    return loops[f][k];
}

// A aresta `e`: os dois vértices (`xy`) e as duas faces (`zw`).
fn sat_edge(s: CollisionWorldShape, e: u32) -> vec4u {
    if (s.kind == COLLISION_SHAPE_CONVEX) {
        let at = collision_hulls[s.hull + 5u] + e * SAT_HULL_EDGE_WORDS;
        return vec4u(collision_hulls[at], collision_hulls[at + 1u], collision_hulls[at + 2u], collision_hulls[at + 3u]);
    }
    let edges = array<vec4u, 12>(
        vec4u(0u, 1u, 2u, 4u), vec4u(2u, 3u, 4u, 3u), vec4u(4u, 5u, 5u, 2u), vec4u(6u, 7u, 3u, 5u),
        vec4u(0u, 2u, 4u, 0u), vec4u(1u, 3u, 1u, 4u), vec4u(4u, 6u, 0u, 5u), vec4u(5u, 7u, 5u, 1u),
        vec4u(0u, 4u, 0u, 2u), vec4u(1u, 5u, 2u, 1u), vec4u(2u, 6u, 3u, 0u), vec4u(3u, 7u, 1u, 3u),
    );
    return edges[e];
}

// O menor de n·v sobre os vértices do poliedro.
fn sat_lowest(s: CollisionWorldShape, n: vec3f) -> f32 {
    let count = sat_vertex_count(s);
    var best = 3.0e38;
    for (var i = 0u; i < count; i++) { best = min(best, dot(n, sat_vertex(s, i))); }
    return best;
}

const SAT_FACE_A: u32 = 0u;
const SAT_FACE_B: u32 = 1u;
const SAT_EDGES: u32 = 2u;

// O eixo de maior separação: a separação (negativa com penetração), a feição (a face de referência, ou as duas
// arestas) e a direção, de A para B.
struct SatAxis {
    separation: f32,
    kind: u32,
    index: u32,
    other: u32,
    axis: vec3f,
}

// Os parâmetros (s, t) dos pontos mais próximos dos segmentos p0p1 e q0q1 (Ericson, 5.1.9).
fn sat_closest_segments(p0: vec3f, p1: vec3f, q0: vec3f, q1: vec3f) -> vec2f {
    let d1 = p1 - p0;
    let d2 = q1 - q0;
    let r = p0 - q0;
    let a = dot(d1, d1);
    let e = dot(d2, d2);
    let f = dot(d2, r);
    if (a <= 1e-18 && e <= 1e-18) { return vec2f(0.0); }
    if (a <= 1e-18) { return vec2f(0.0, clamp(f / e, 0.0, 1.0)); }
    let c = dot(d1, r);
    if (e <= 1e-18) { return vec2f(clamp(-c / a, 0.0, 1.0), 0.0); }
    let b = dot(d1, d2);
    let denom = a * e - b * b;
    var s = 0.0;
    if (denom > 1e-12 * a * e) { s = clamp((b * f - c * e) / denom, 0.0, 1.0); }
    var t = (b * s + f) / e;
    if (t < 0.0) {
        t = 0.0;
        s = clamp(-c / a, 0.0, 1.0);
    } else if (t > 1.0) {
        t = 1.0;
        s = clamp((b - c) / a, 0.0, 1.0);
    }
    return vec2f(s, t);
}

// O eixo de maior separação de dois poliedros, preferindo face a aresta e a face de A à de B.
fn sat_axis(a: CollisionWorldShape, b: CollisionWorldShape) -> SatAxis {
    var best_a = -3.0e38;
    var index_a = 0u;
    let faces_a = sat_face_count(a);
    for (var f = 0u; f < faces_a; f++) {
        let plane = sat_face_plane(a, f);
        let s = sat_lowest(b, plane.xyz) - plane.w;
        if (s > best_a) {
            best_a = s;
            index_a = f;
        }
    }
    var best_b = -3.0e38;
    var index_b = 0u;
    let faces_b = sat_face_count(b);
    for (var f = 0u; f < faces_b; f++) {
        let plane = sat_face_plane(b, f);
        let s = sat_lowest(a, plane.xyz) - plane.w;
        if (s > best_b) {
            best_b = s;
            index_b = f;
        }
    }
    var best_e = -3.0e38;
    var edge_a = 0u;
    var edge_b = 0u;
    var edge_axis = vec3f(0.0, 1.0, 0.0);
    let edges_a = sat_edge_count(a);
    let edges_b = sat_edge_count(b);
    for (var i = 0u; i < edges_a; i++) {
        let ea = sat_edge(a, i);
        let pa = sat_vertex(a, ea.x);
        let da = sat_vertex(a, ea.y) - pa;
        let an = sat_face_plane(a, ea.z).xyz;
        let bn = sat_face_plane(a, ea.w).xyz;
        let bxa = cross(bn, an);
        for (var j = 0u; j < edges_b; j++) {
            let eb = sat_edge(b, j);
            // As normais das faces de B entram negadas (a soma de Minkowski de A com −B): os arcos (an, bn) e (cn, dn)
            // se cruzam na esfera de Gauss quando as arestas formam face na soma.
            let cn = -sat_face_plane(b, eb.z).xyz;
            let dn = -sat_face_plane(b, eb.w).xyz;
            let cba = dot(cn, bxa);
            let dba = dot(dn, bxa);
            let dxc = cross(dn, cn);
            let adc = dot(an, dxc);
            let bdc = dot(bn, dxc);
            if (!(cba * dba < 0.0 && adc * bdc < 0.0 && cba * bdc > 0.0)) { continue; }
            let pb = sat_vertex(b, eb.x);
            let db = sat_vertex(b, eb.y) - pb;
            var axis = cross(da, db);
            let l = length(axis);
            if (l <= SAT_PARALLEL * length(da) * length(db)) { continue; }
            axis /= l;
            // Para fora de A.
            if (dot(axis, pa - a.pos) < 0.0) { axis = -axis; }
            let s = dot(axis, pb - pa);
            if (s > best_e) {
                best_e = s;
                edge_a = i;
                edge_b = j;
                edge_axis = axis;
            }
        }
    }
    // Com penetração, a aresta só vence a face por uma fração da profundidade (um eixo de aresta quase igual à normal de
    // uma face daria um ponto só onde a face dá o contorno inteiro); e a face de B, a de A.
    let face = max(best_a, best_b);
    if (best_e > face + SAT_EDGE_RELATIVE * max(-face, 0.0) + SAT_FACE_BIAS) {
        return SatAxis(best_e, SAT_EDGES, edge_a, edge_b, edge_axis);
    }
    if (best_b > best_a + SAT_FACE_RELATIVE * max(-best_a, 0.0) + SAT_FACE_BIAS) {
        return SatAxis(best_b, SAT_FACE_B, index_b, 0u, -sat_face_plane(b, index_b).xyz);
    }
    return SatAxis(best_a, SAT_FACE_A, index_a, 0u, sat_face_plane(a, index_a).xyz);
}

// O contorno que se recorta: os pontos, a identidade de cada um e a do lado que sai dele. A identidade é estável
// enquanto o contato existe (a partida a quente do solver a usa): um vértice da face incidente (a posição dele no
// contorno); o cruzamento de um lado da incidente com um lado da de referência; ou um canto da de referência (o
// cruzamento de dois lados dela). O lado que sai de um ponto é um lado da incidente (o índice dele) ou um lado da de
// referência (`SAT_SIDE_REFERENCE` mais o índice).
struct SatOutline {
    points: array<vec3f, SAT_CLIP_POINTS>,
    ids: array<u32, SAT_CLIP_POINTS>,
    sides: array<u32, SAT_CLIP_POINTS>,
    count: u32,
}

const SAT_SIDE_REFERENCE: u32 = 64u;

// A identidade do ponto em que o lado `side` do contorno cruza o lado `by` da face de referência.
fn sat_crossing_id(side: u32, by: u32) -> u32 {
    if (side >= SAT_SIDE_REFERENCE) { return (2u << 12u) | ((side & 63u) << 6u) | by; }
    return (1u << 12u) | (side << 6u) | by;
}

// Recorta o contorno pelo semiespaço dot(n, p) ≤ offset — o lado `by` da face de referência (Sutherland–Hodgman).
fn sat_clip(outline: ptr<function, SatOutline>, n: vec3f, offset: f32, by: u32) {
    var out: SatOutline;
    out.count = 0u;
    let total = (*outline).count;
    for (var k = 0u; k < total; k++) {
        let p = (*outline).points[k];
        let q = (*outline).points[(k + 1u) % total];
        let side = (*outline).sides[k];
        let dp = dot(n, p) - offset;
        let dq = dot(n, q) - offset;
        if (dp <= 0.0 && out.count < SAT_CLIP_POINTS) {
            out.points[out.count] = p;
            out.ids[out.count] = (*outline).ids[k];
            out.sides[out.count] = side;
            out.count += 1u;
        }
        if (((dp < 0.0 && dq > 0.0) || (dp > 0.0 && dq < 0.0)) && out.count < SAT_CLIP_POINTS) {
            out.points[out.count] = p + (q - p) * (dp / (dp - dq));
            out.ids[out.count] = sat_crossing_id(side, by);
            // Saindo do semiespaço, o contorno segue pelo lado da de referência; entrando, pelo lado em que estava.
            out.sides[out.count] = select(side, SAT_SIDE_REFERENCE | by, dp < 0.0);
            out.count += 1u;
        }
    }
    *outline = out;
}

// Os candidatos a contato de dois poliedros a menos de `margin`: a normal (de B para A) e os pontos (em B).
fn sat_manifold(a: CollisionWorldShape, b: CollisionWorldShape, margin: f32) -> CollisionManifold {
    var m: CollisionManifold;
    m.count = 0u;
    let axis = sat_axis(a, b);
    m.normal = -axis.axis;
    if (axis.separation > margin) { return m; }
    if (axis.kind == SAT_EDGES) {
        let ea = sat_edge(a, axis.index);
        let eb = sat_edge(b, axis.other);
        let q0 = sat_vertex(b, eb.x);
        let q1 = sat_vertex(b, eb.y);
        let st = sat_closest_segments(sat_vertex(a, ea.x), sat_vertex(a, ea.y), q0, q1);
        collision_manifold_add(&m, q0 + (q1 - q0) * st.y, axis.separation, (1u << 31u) | (axis.index << 12u) | axis.other);
        return m;
    }
    let ref_is_a = axis.kind == SAT_FACE_A;
    var ref_shape = b;
    var inc_shape = a;
    if (ref_is_a) {
        ref_shape = a;
        inc_shape = b;
    }
    let face = sat_face_plane(ref_shape, axis.index);
    // A face incidente: a de normal mais contrária à de referência.
    var incident = 0u;
    var lowest = 3.0e38;
    let faces = sat_face_count(inc_shape);
    for (var f = 0u; f < faces; f++) {
        let d = dot(sat_face_plane(inc_shape, f).xyz, face.xyz);
        if (d < lowest) {
            lowest = d;
            incident = f;
        }
    }
    var outline: SatOutline;
    outline.count = min(sat_face_sides(inc_shape, incident), SAT_CLIP_POINTS);
    for (var k = 0u; k < outline.count; k++) {
        outline.points[k] = sat_vertex(inc_shape, sat_face_vertex(inc_shape, incident, k));
        outline.ids[k] = k;
        outline.sides[k] = k;
    }
    let sides = sat_face_sides(ref_shape, axis.index);
    for (var k = 0u; k < sides; k++) {
        let p = sat_vertex(ref_shape, sat_face_vertex(ref_shape, axis.index, k));
        let q = sat_vertex(ref_shape, sat_face_vertex(ref_shape, axis.index, (k + 1u) % sides));
        // O lado da face de referência: o plano que passa pela aresta, para fora do contorno.
        let side = normalize(cross(q - p, face.xyz));
        sat_clip(&outline, side, dot(side, p), k);
    }
    // A normal de B para A: a contrária da de A, ou a de B.
    m.normal = select(face.xyz, -face.xyz, ref_is_a);
    // A feição: as duas faces e a identidade do ponto no contorno.
    let faces_id = (select(1u, 0u, ref_is_a) << 30u) | (axis.index << 22u) | (incident << 14u);
    for (var k = 0u; k < outline.count; k++) {
        let gap = dot(face.xyz, outline.points[k]) - face.w;
        if (gap > margin) { continue; }
        // O ponto em B: o do contorno de B (referência em A), ou a projeção na face de B (referência em B).
        let point = select(outline.points[k] - face.xyz * gap, outline.points[k], ref_is_a);
        collision_manifold_add(&m, point, gap, faces_id | outline.ids[k]);
    }
    return m;
}
