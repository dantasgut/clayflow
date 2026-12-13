// O contato do corpo mole e do tecido consigo e com os outros do mesmo solver (spec 046, R6; T075): vértice contra
// triângulo e aresta contra aresta, entre os triângulos da superfície (o pool das faces do solver, resolvido pela C2) —
// um tecido dobrado não se atravessa, dois corpos do mesmo solver também não. Roda a cada iteração do solver de
// posição, depois das restrições: os centros dos triângulos vão para a grade de pontos do motor (`SpatialHashGrid`), cada
// vértice procura os triângulos das células em volta e cada triângulo, as arestas dos vizinhos; a correção de cada
// par se soma por átomos em ponto fixo e a média é aplicada (Jacobi: o resultado não depende da ordem).
//
// O lado de cada par é o do começo do subpasso (`pos`): o vértice que atravessou o triângulo durante a iteração volta
// para o lado de que veio — o contato não empurra pelo outro lado. Com atrito (Müller et al., "Unified Particle Physics
// for Real-Time Applications", 2014; o mesmo das partículas contra o sólido): o deslocamento tangencial relativo dos
// dois lados no subpasso é desfeito por inteiro quando cabe em μ estático · a penetração (prende); senão, reduzido de
// μ dinâmico · a penetração — sem ele, um corpo apoiado em outro escorrega com qualquer inclinação das normais.
// Requer: `position_step`, `particles`, `live`, `pool_live`, `spatial_hash`, `soft_faces`,
// `soft_self` (os parâmetros), `soft_face_items`, `soft_cell_start`, `soft_cell_count`,
// `soft_cell_items`, `soft_self_delta`.

// Triângulos percorridos por balde, no máximo.
const SOFT_SELF_WALK: u32 = 64u;
// A escala do ponto fixo das correções (m): 2⁻²⁰ m de passo, até ±2 km por soma.
const SOFT_SELF_FIXED: f32 = 1048576.0;

fn soft_self_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

fn soft_self_face(f: u32) -> vec3u {
    let face = soft_faces[f];
    return vec3u(face.a, face.b, face.c);
}

// O inverso da massa da partícula (0: fixa).
fn soft_self_w(i: u32) -> f32 {
    return particles[i].pos.w;
}

// A partícula não anda no subpasso: a predição é a posição, exatamente — a do corpo que dorme (a predição comum a deixa
// assim; spec 045, T047) ou a fixa. A acordada sempre anda (a gravidade da predição). O par de duas paradas não tem o
// que corrigir: pulado antes da conta (spec 045, T053; sem a ligação do canal do sono, que passaria do teto do estágio).
fn soft_self_still(i: u32) -> bool {
    return all(particles[i].pred.xyz == particles[i].pos.xyz);
}

// O atrito do par (estático, dinâmico) dos materiais das partículas `i` e `j`: a média geométrica (como no sólido).
fn soft_self_mu(i: u32, j: u32) -> vec2f {
    let a = material_of(body_of(particles[i].block));
    let b = material_of(body_of(particles[j].block));
    return sqrt(vec2f(a.static_friction, a.dynamic_friction) * vec2f(b.static_friction, b.dynamic_friction));
}

// A correção relativa do atrito para o deslocamento relativo `rel` no subpasso, com a normal `normal` e a penetração
// `depth` (do lado A menos o lado B; cada lado recebe a sua parte pelos pesos).
fn soft_self_friction(rel: vec3f, normal: vec3f, depth: f32, mu: vec2f) -> vec3f {
    let tangential = rel - dot(rel, normal) * normal;
    let lt = length(tangential);
    if (lt < 1e-12) { return vec3f(0.0); }
    if (lt <= mu.x * depth) { return -tangential; }
    return -tangential * min(mu.y * depth / lt, 1.0);
}

// Os centros dos triângulos para a grade (o vivo, pela partícula `a`).
// A sobrerrelaxação da média das correções (Jacobi): com um nó em vários pares, a média sozinha converge devagar, e um
// corpo pesado por cima afunda no de baixo (o cubo de 32 kg sobre o outro ficava 0,3 cm dentro dele); 1,5 mantém a
// espessura (o mesmo fator usual da média de Jacobi nos solvers de posição).
const SOFT_SELF_RELAXATION: f32 = 1.5;

@compute @workgroup_size(WORKGROUP_SIZE)
fn soft_self_items_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let f = soft_self_index(gid3, nwg);
    if (f >= soft_self.faces) { return; }
    let t = soft_self_face(f);
    if (!pool_live(live[t.x >> 5u], t.x)) {
        soft_face_items[f] = vec4f(0.0, 0.0, 0.0, -1.0);
        return;
    }
    let c = (particles[t.x].pred.xyz + particles[t.y].pred.xyz + particles[t.z].pred.xyz) / 3.0;
    soft_face_items[f] = vec4f(c, 1.0);
}

// Soma a correção `d` na partícula `i` (em ponto fixo) e conta o par — só quem recebe correção: a ponta de aresta com
// peso zero (o ponto mais próximo na outra ponta) ou a partícula fixa não diluem a média das outras.
fn soft_self_push(i: u32, d: vec3f) {
    if (all(d == vec3f(0.0))) { return; }
    let q = vec3i(clamp(d * SOFT_SELF_FIXED, vec3f(-2.0e9), vec3f(2.0e9)));
    atomicAdd(&soft_self_delta[4u * i], q.x);
    atomicAdd(&soft_self_delta[4u * i + 1u], q.y);
    atomicAdd(&soft_self_delta[4u * i + 2u], q.z);
    atomicAdd(&soft_self_delta[4u * i + 3u], 1);
}

// O ponto do triângulo `abc` mais próximo de `p` e as coordenadas baricêntricas dele (Ericson, 5.1.5).
struct SoftSelfClosest {
    point: vec3f,
    bary: vec3f,
}

fn soft_self_closest(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> SoftSelfClosest {
    let ab = b - a;
    let ac = c - a;
    let ap = p - a;
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if (d1 <= 0.0 && d2 <= 0.0) { return SoftSelfClosest(a, vec3f(1.0, 0.0, 0.0)); }
    let bp = p - b;
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if (d3 >= 0.0 && d4 <= d3) { return SoftSelfClosest(b, vec3f(0.0, 1.0, 0.0)); }
    let vc = d1 * d4 - d3 * d2;
    if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
        let v = d1 / (d1 - d3);
        return SoftSelfClosest(a + ab * v, vec3f(1.0 - v, v, 0.0));
    }
    let cp = p - c;
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if (d6 >= 0.0 && d5 <= d6) { return SoftSelfClosest(c, vec3f(0.0, 0.0, 1.0)); }
    let vb = d5 * d2 - d1 * d6;
    if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
        let w = d2 / (d2 - d6);
        return SoftSelfClosest(a + ac * w, vec3f(1.0 - w, 0.0, w));
    }
    let va = d3 * d6 - d5 * d4;
    if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return SoftSelfClosest(b + (c - b) * w, vec3f(0.0, 1.0 - w, w));
    }
    let denom = 1.0 / (va + vb + vc);
    let v = vb * denom;
    let w = vc * denom;
    return SoftSelfClosest(a + ab * v + ac * w, vec3f(1.0 - v - w, v, w));
}

// Vértice contra triângulo: a partícula `i` contra os triângulos das células em volta dela (menos os dela).
@compute @workgroup_size(WORKGROUP_SIZE)
fn soft_self_vertex_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = soft_self_index(gid3, nwg);
    if (i >= position_step.count || !pool_live(live[i >> 5u], i)) { return; }
    let thickness = soft_self.thickness;
    let p = particles[i].pred.xyz;
    let p0 = particles[i].pos.xyz;
    let wi = soft_self_w(i);
    let still = all(p == p0);
    let home = sh_cell(p, soft_self.cell);
    for (var z = -1; z <= 1; z++) {
        for (var y = -1; y <= 1; y++) {
            for (var x = -1; x <= 1; x++) {
                let cell = home + vec3i(x, y, z);
                let bucket = sh_hash(cell, soft_self.table_mask);
                let start = soft_cell_start[bucket];
                let count = min(soft_cell_count[bucket], SOFT_SELF_WALK);
                for (var k = 0u; k < count; k++) {
                    let f = soft_cell_items[start + k];
                    let item = soft_face_items[f];
                    if (item.w < 0.0 || any(sh_cell(item.xyz, soft_self.cell) != cell)) { continue; }
                    let t = soft_self_face(f);
                    if (t.x == i || t.y == i || t.z == i) { continue; }
                    if (still && soft_self_still(t.x) && soft_self_still(t.y) && soft_self_still(t.z)) { continue; }
                    let a = particles[t.x].pred.xyz;
                    let b = particles[t.y].pred.xyz;
                    let c = particles[t.z].pred.xyz;
                    let q = soft_self_closest(p, a, b, c);
                    // Só o ponto do interior do triângulo: na borda dele, o par é das arestas (no plano de um pano, o
                    // vértice ao lado do triângulo não é contato).
                    if (any(q.bary <= vec3f(1e-6))) { continue; }
                    let gap = p - q.point;
                    let dist = length(gap);
                    if (dist >= thickness) { continue; }
                    // O lado do começo do subpasso: o vértice volta para ele.
                    let a0 = particles[t.x].pos.xyz;
                    let n0 = cross(particles[t.y].pos.xyz - a0, particles[t.z].pos.xyz - a0);
                    let n = cross(b - a, c - a);
                    let nl = length(n);
                    if (nl < 1e-20) { continue; }
                    // No começo do subpasso o vértice estava claramente de um lado do triângulo: o vértice quase no plano
                    // dele é um vizinho na superfície (num pano quase plano, o lado sairia ao acaso), não um contato.
                    let n0l = length(n0);
                    if (n0l < 1e-20) { continue; }
                    let before = dot(p0 - a0, n0) / n0l;
                    if (abs(before) < 0.25 * thickness) { continue; }
                    let side = select(-1.0, 1.0, before >= 0.0);
                    let normal = side * n / nl;
                    // A distância na normal, com o sinal do lado de que o vértice veio (negativa: atravessou).
                    let along = dot(gap, normal);
                    let depth = thickness - along;
                    if (depth <= 0.0) { continue; }
                    let w = vec3f(soft_self_w(t.x), soft_self_w(t.y), soft_self_w(t.z));
                    let total = wi + dot(q.bary * q.bary, w);
                    if (total <= 0.0) { continue; }
                    let s = depth / total;
                    // O atrito: o deslocamento do vértice relativo ao ponto do triângulo no subpasso.
                    let start = particles[t.x].pos.xyz * q.bary.x + particles[t.y].pos.xyz * q.bary.y
                        + particles[t.z].pos.xyz * q.bary.z;
                    let fr = soft_self_friction((p - p0) - (q.point - start), normal, depth, soft_self_mu(i, t.x)) / total;
                    soft_self_push(i, wi * (s * normal + fr));
                    soft_self_push(t.x, -w.x * q.bary.x * (s * normal + fr));
                    soft_self_push(t.y, -w.y * q.bary.y * (s * normal + fr));
                    soft_self_push(t.z, -w.z * q.bary.z * (s * normal + fr));
                }
            }
        }
    }
}

// Os pontos mais próximos dos segmentos `p1q1` e `p2q2` (Ericson, 5.1.9): as frações em cada um.
fn soft_self_segments(p1: vec3f, q1: vec3f, p2: vec3f, q2: vec3f) -> vec2f {
    let d1 = q1 - p1;
    let d2 = q2 - p2;
    let r = p1 - p2;
    let a = dot(d1, d1);
    let e = dot(d2, d2);
    let f = dot(d2, r);
    if (a <= 1e-20 && e <= 1e-20) { return vec2f(0.0); }
    if (a <= 1e-20) { return vec2f(0.0, clamp(f / e, 0.0, 1.0)); }
    let c = dot(d1, r);
    if (e <= 1e-20) { return vec2f(clamp(-c / a, 0.0, 1.0), 0.0); }
    let b = dot(d1, d2);
    let denom = a * e - b * b;
    var s = 0.0;
    if (denom > 1e-20) { s = clamp((b * f - c * e) / denom, 0.0, 1.0); }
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

// Aresta contra aresta: as três arestas do triângulo `f` contra as dos triângulos `g` > `f` das células em volta do
// centro dele (cada par de triângulos uma vez; as arestas que partilham partícula ficam de fora).
@compute @workgroup_size(WORKGROUP_SIZE)
fn soft_self_edge_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let f = soft_self_index(gid3, nwg);
    if (f >= soft_self.faces) { return; }
    let item = soft_face_items[f];
    if (item.w < 0.0) { return; }
    let thickness = soft_self.thickness;
    let tf = soft_self_face(f);
    let still = soft_self_still(tf.x) && soft_self_still(tf.y) && soft_self_still(tf.z);
    let home = sh_cell(item.xyz, soft_self.cell);
    for (var z = -1; z <= 1; z++) {
        for (var y = -1; y <= 1; y++) {
            for (var x = -1; x <= 1; x++) {
                let cell = home + vec3i(x, y, z);
                let bucket = sh_hash(cell, soft_self.table_mask);
                let start = soft_cell_start[bucket];
                let count = min(soft_cell_count[bucket], SOFT_SELF_WALK);
                for (var k = 0u; k < count; k++) {
                    let g = soft_cell_items[start + k];
                    if (g <= f) { continue; }
                    let other = soft_face_items[g];
                    if (other.w < 0.0 || any(sh_cell(other.xyz, soft_self.cell) != cell)) { continue; }
                    let tg = soft_self_face(g);
                    if (still && soft_self_still(tg.x) && soft_self_still(tg.y) && soft_self_still(tg.z)) { continue; }
                    for (var ea = 0u; ea < 3u; ea++) {
                        let i0 = tf[ea];
                        let i1 = tf[(ea + 1u) % 3u];
                        for (var eb = 0u; eb < 3u; eb++) {
                            let j0 = tg[eb];
                            let j1 = tg[(eb + 1u) % 3u];
                            if (i0 == j0 || i0 == j1 || i1 == j0 || i1 == j1) { continue; }
                            soft_self_edge_pair(i0, i1, j0, j1, thickness);
                        }
                    }
                }
            }
        }
    }
}

// O par de arestas `i0i1` e `j0j1`: mais perto que a espessura, as duas se afastam na direção entre os pontos mais
// próximos, com o lado do começo do subpasso.
fn soft_self_edge_pair(i0: u32, i1: u32, j0: u32, j1: u32, thickness: f32) {
    let p1 = particles[i0].pred.xyz;
    let q1 = particles[i1].pred.xyz;
    let p2 = particles[j0].pred.xyz;
    let q2 = particles[j1].pred.xyz;
    let st = soft_self_segments(p1, q1, p2, q2);
    let c1 = mix(p1, q1, st.x);
    let c2 = mix(p2, q2, st.y);
    let gap = c1 - c2;
    let dist = length(gap);
    if (dist >= thickness) { return; }
    // O lado do começo do subpasso (os mesmos pontos das arestas).
    let gap0 = mix(particles[i0].pos.xyz, particles[i1].pos.xyz, st.x)
        - mix(particles[j0].pos.xyz, particles[j1].pos.xyz, st.y);
    let l0 = length(gap0);
    if (l0 < 1e-12 && dist < 1e-12) { return; }
    var normal = select(gap / max(dist, 1e-12), gap0 / max(l0, 1e-12), l0 > 1e-12);
    let along = dot(gap, normal);
    let depth = thickness - along;
    if (depth <= 0.0) { return; }
    let w = vec4f(soft_self_w(i0), soft_self_w(i1), soft_self_w(j0), soft_self_w(j1));
    let b = vec4f(1.0 - st.x, st.x, 1.0 - st.y, st.y);
    let total = dot(b * b, w);
    if (total <= 0.0) { return; }
    let s = depth / total;
    // O atrito: o deslocamento relativo dos dois pontos mais próximos no subpasso.
    let moved = (c1 - mix(particles[i0].pos.xyz, particles[i1].pos.xyz, st.x))
        - (c2 - mix(particles[j0].pos.xyz, particles[j1].pos.xyz, st.y));
    let fr = soft_self_friction(moved, normal, depth, soft_self_mu(i0, j0)) / total;
    soft_self_push(i0, w.x * b.x * (s * normal + fr));
    soft_self_push(i1, w.y * b.y * (s * normal + fr));
    soft_self_push(j0, -w.z * b.z * (s * normal + fr));
    soft_self_push(j1, -w.w * b.w * (s * normal + fr));
}

// A média das correções de cada partícula, na posição prevista; as somas recomeçam.
@compute @workgroup_size(WORKGROUP_SIZE)
fn soft_self_apply_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = soft_self_index(gid3, nwg);
    if (i >= position_step.count) { return; }
    let n = atomicExchange(&soft_self_delta[4u * i + 3u], 0);
    let q = vec3i(
        atomicExchange(&soft_self_delta[4u * i], 0),
        atomicExchange(&soft_self_delta[4u * i + 1u], 0),
        atomicExchange(&soft_self_delta[4u * i + 2u], 0),
    );
    if (n == 0) { return; }
    let d = SOFT_SELF_RELAXATION * vec3f(q) / SOFT_SELF_FIXED / f32(n);
    particles[i].pred = vec4f(particles[i].pred.xyz + d, particles[i].pred.w);
}
