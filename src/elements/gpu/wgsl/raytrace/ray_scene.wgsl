// Consulta da estrutura de raios da cena (spec 033, R1; FR-001, FR-003): `ray_scene_hit` devolve o acerto mais próximo
// (distância, instância, primitiva, baricêntricas, ponto, normal interpolada em mundo, registro `Renderable`) e
// `ray_scene_occluded` responde se algo bloqueia o segmento — pela hierarquia de cima sobre as instâncias e, em cada
// instância atingida, pela de baixo em espaço de objeto (a direção não é normalizada, então a distância é a de mundo).
// Quem consulta não conhece a origem da geometria: malhas, superfícies, grafos e partículas respondem igual.
// Requer: ray_common, ray_geometry_read, ray_bvh_read, ray_scene_info.

/** Acerto de um raio. `t = RAY_MISS` sem acerto. */
struct RayHit {
    t: f32,
    instance: u32,
    primitive: u32,
    renderable: u32,
    bary: vec2f,
    /** Lado de fora (1) ou de dentro (−1) da face geométrica, visto pelo raio. */
    face: f32,
    position: vec3f,
    normal: vec3f,
    uv: vec2f,
}

/** Pilha da travessia (a mesma da referência). */
const RAY_STACK: u32 = 32u;
/** Teto de nós visitados por travessia (salvaguarda contra uma hierarquia ainda incompleta). */
const RAY_MAX_VISITS: u32 = 4096u;

fn ray_miss() -> RayHit {
    return RayHit(RAY_MISS, NONE, NONE, NONE, vec2f(0.0), 1.0, vec3f(0.0), vec3f(0.0, 1.0, 0.0), vec2f(0.0));
}

/** Nó local de uma hierarquia que começa no nó `base` (relativo à região de nós). */
fn ray_node(base: u32, local: u32) -> RayNode {
    return ray_node_at(ray_scene_info.nodeFirst + (base + local) * RAY_NODE_WORDS);
}

/** Primitiva local `prim` da hierarquia `blas`: distância em [0, t_max) em espaço de objeto, ou `RAY_MISS`. */
fn ray_primitive(blas: vec4u, prim: u32, o: vec3f, d: vec3f, t_max: f32) -> vec3f {
    if (blas.w == RAY_KIND_SPHERES) {
        let s = ray_sphere_at(ray_scene_info.sphereFirst + (blas.y + prim) * RAY_SPHERE_WORDS);
        return vec3f(ray_sphere(o, d, s.xyz, s.w, t_max), 0.0, 0.0);
    }
    let tri = ray_triangle_at(ray_scene_info.triangleFirst + (blas.y + prim) * RAY_TRIANGLE_WORDS);
    if (tri.x == NONE) { return vec3f(RAY_MISS, 0.0, 0.0); }
    let vf = ray_scene_info.vertexFirst;
    return ray_triangle(o, d, ray_vertex_position_at(vf + tri.x * RAY_VERTEX_WORDS),
        ray_vertex_position_at(vf + tri.y * RAY_VERTEX_WORDS), ray_vertex_position_at(vf + tri.z * RAY_VERTEX_WORDS),
        t_max);
}

/** Acerto numa hierarquia de baixo: distância, baricêntricas e a primitiva (`NONE` sem acerto). */
struct RayBlasHit {
    t: f32,
    uv: vec2f,
    primitive: u32,
}

/** Acerto mais próximo na hierarquia de baixo `blas` (espaço de objeto); `first` para no primeiro acerto. */
fn ray_blas_hit(blas: vec4u, leaf_size: u32, o: vec3f, d: vec3f, t_max: f32, first: bool) -> RayBlasHit {
    var best = RayBlasHit(t_max, vec2f(0.0), NONE);
    let inv = ray_inverse(d);
    var stack: array<u32, RAY_STACK>;
    var sp = 0u;
    stack[0] = 0u;
    sp = 1u;
    var visits = 0u;
    loop {
        if (sp == 0u || visits >= RAY_MAX_VISITS) { break; }
        visits = visits + 1u;
        sp = sp - 1u;
        let node = ray_node(blas.x, stack[sp]);
        if (ray_box(o, inv, node.lo, node.hi, best.t) == RAY_MISS) { continue; }
        let left = node.left;
        let right = node.right;
        if ((left & RAY_LEAF) != 0u) {
            // Folha: `leafSize` primitivas consecutivas a partir de `right` (sem passar do total).
            let end = min(right + leaf_size, blas.z);
            var found = false;
            for (var p = right; p < end; p++) {
                let h = ray_primitive(blas, p, o, d, best.t);
                if (h.x < best.t) {
                    best = RayBlasHit(h.x, h.yz, p);
                    found = true;
                }
            }
            if (found && first) { break; }
            continue;
        }
        let ln = ray_node(blas.x, left);
        let rn = ray_node(blas.x, right);
        let tl = ray_box(o, inv, ln.lo, ln.hi, best.t);
        let tr = ray_box(o, inv, rn.lo, rn.hi, best.t);
        // O filho mais próximo por último na pilha (sai primeiro).
        let near_left = tl <= tr;
        let far = select(left, right, near_left);
        let near = select(right, left, near_left);
        if (select(tl, tr, near_left) != RAY_MISS && sp < RAY_STACK) { stack[sp] = far; sp = sp + 1u; }
        if (select(tr, tl, near_left) != RAY_MISS && sp < RAY_STACK) { stack[sp] = near; sp = sp + 1u; }
    }
    return best;
}

/**
 * Travessia de dois níveis: (t, u, v, primitiva) e a instância (`NONE` sem acerto), sem a instância `exclude`. Com
 * `first` (o raio de sombra: para no primeiro acerto), sem as instâncias cujo material não projeta sombra.
 */
// As marcas de instância que os raios que não são de sombra pulam (0: nenhuma; ver `ray_scene_gather`).
var<private> ray_scene_passes: u32;

// As marcas de instância que o raio exige (0: nenhuma): com alguma, só as instâncias que a têm valem
// (`ray_light_through`: só as folhas que a luz atravessa em linha reta).
var<private> ray_scene_only_marks: u32;

// Quem chama `light_transmission` já contou as folhas que a luz atravessa em linha reta no caminho até o ponto (os
// fótons das cáusticas: a saída deles fica antes de toda folha, e a reta da célula já achou a folha que cruza):
// `ray_light_through` não lança o raio dela e devolve 1.
var<private> ray_scene_sheets_counted: bool;

// Quem consulta uma geometria só (spec 049: o grafo de geometria que lança raios ou pergunta a distância a outra): a
// faixa de registros `Renderable` `[primeiro, primeiro + quantos)` cujas instâncias valem. `quantos = 0` (o padrão): todas.
var<private> ray_scene_only: vec2u;

fn ray_scene_wanted(renderable: u32) -> bool {
    return ray_scene_only.y == 0u || renderable - ray_scene_only.x < ray_scene_only.y;
}

fn ray_scene_trace(origin: vec3f, dir: vec3f, t_max: f32, first: bool, exclude: u32) -> RayHit {
    var hit = ray_miss();
    let count = ray_scene_info.instanceCount;
    if (count == 0u) { return hit; }
    var best = t_max;
    var best_uv = vec2f(0.0);
    let inv = ray_inverse(dir);
    var stack: array<u32, RAY_STACK>;
    stack[0] = ray_scene_info.tlasRoot;
    var sp = 1u;
    var visits = 0u;
    loop {
        if (sp == 0u || visits >= RAY_MAX_VISITS) { break; }
        visits = visits + 1u;
        sp = sp - 1u;
        let local = stack[sp];
        let node = ray_node(0u, local);
        if (ray_box(origin, inv, node.lo, node.hi, best) == RAY_MISS) { continue; }
        let left = node.left;
        let right = node.right;
        if ((left & RAY_LEAF) != 0u) {
            let iw = ray_scene_info.instanceFirst + right * RAY_INSTANCE_WORDS;
            let ids = ray_instance_ids_at(iw);
            if (ids.z == RAY_KIND_VOLUME || right == exclude || !ray_scene_wanted(ids.y)) { continue; }
            if (first && (ids.w & RAY_INSTANCE_NO_SHADOW) != 0u) { continue; }
            if (!first && (ids.w & RAY_INSTANCE_SHADOW_ONLY) != 0u) { continue; }
            if (!first && (ids.w & ray_scene_passes) != 0u) { continue; }
            if (ray_scene_only_marks != 0u && (ids.w & ray_scene_only_marks) == 0u) { continue; }
            let bw = ray_scene_info.blasFirst + ids.x * RAY_BLAS_WORDS;
            let to_object = ray_instance_to_object_at(iw);
            let o = (to_object * vec4f(origin, 1.0)).xyz;
            let d = (to_object * vec4f(dir, 0.0)).xyz;
            let h = ray_blas_hit(ray_blas_a(bw), max(ray_blas_b(bw).z, 1u), o, d, best, first);
            if (h.primitive != NONE && h.t < best) {
                best = h.t;
                best_uv = h.uv;
                hit.instance = right;
                hit.primitive = h.primitive;
                if (first) { break; }
            }
            continue;
        }
        // Nós da TLAS: filhos locais à hierarquia de cima (que começa em `tlasRoot`).
        let base = ray_scene_info.tlasRoot;
        let ln = ray_node(base, left);
        let rn = ray_node(base, right);
        let tl = ray_box(origin, inv, ln.lo, ln.hi, best);
        let tr = ray_box(origin, inv, rn.lo, rn.hi, best);
        let near_left = tl <= tr;
        let far = base + select(left, right, near_left);
        let near = base + select(right, left, near_left);
        if (select(tl, tr, near_left) != RAY_MISS && sp < RAY_STACK) { stack[sp] = far; sp = sp + 1u; }
        if (select(tr, tl, near_left) != RAY_MISS && sp < RAY_STACK) { stack[sp] = near; sp = sp + 1u; }
    }
    if (hit.instance == NONE) { return hit; }
    hit.t = best;
    hit.bary = best_uv;
    return hit;
}

/** Completa o acerto: ponto, normal interpolada em mundo, uv, lado da face e registro `Renderable`. */
fn ray_scene_resolve(hit_in: RayHit, origin: vec3f, dir: vec3f) -> RayHit {
    var hit = hit_in;
    if (hit.instance == NONE) { return hit; }
    let inst = ray_instance_at(ray_scene_info.instanceFirst + hit.instance * RAY_INSTANCE_WORDS);
    let blas = ray_blas_a(ray_scene_info.blasFirst + inst.ids.x * RAY_BLAS_WORDS);
    hit.renderable = inst.ids.y;
    hit.position = origin + dir * hit.t;
    // Normais em mundo pela transposta da inversa (as colunas de `toObject`).
    let n3 = affine_normal_of_inverse(inst.toObject);
    var geometric: vec3f;
    if (blas.w == RAY_KIND_SPHERES) {
        let s = ray_sphere_at(ray_scene_info.sphereFirst + (blas.y + hit.primitive) * RAY_SPHERE_WORDS);
        let o = (inst.toObject * vec4f(hit.position, 1.0)).xyz;
        geometric = normalize(n3 * (o - s.xyz));
        hit.normal = geometric;
        hit.uv = vec2f(0.0);
    } else {
        let tri = ray_triangle_at(ray_scene_info.triangleFirst + (blas.y + hit.primitive) * RAY_TRIANGLE_WORDS);
        let vf = ray_scene_info.vertexFirst;
        let a = ray_vertex_at(vf + tri.x * RAY_VERTEX_WORDS);
        let b = ray_vertex_at(vf + tri.y * RAY_VERTEX_WORDS);
        let c = ray_vertex_at(vf + tri.z * RAY_VERTEX_WORDS);
        let w = vec3f(1.0 - hit.bary.x - hit.bary.y, hit.bary.x, hit.bary.y);
        geometric = normalize(n3 * cross(b.position.xyz - a.position.xyz, c.position.xyz - a.position.xyz));
        let shading = a.normal.xyz * w.x + b.normal.xyz * w.y + c.normal.xyz * w.z;
        hit.normal = select(geometric, normalize(n3 * shading), dot(shading, shading) > 1e-12);
        hit.uv = vec2f(a.position.w, a.normal.w) * w.x + vec2f(b.position.w, b.normal.w) * w.y
            + vec2f(c.position.w, c.normal.w) * w.z;
    }
    hit.face = select(-1.0, 1.0, dot(geometric, dir) < 0.0);
    return hit;
}

/**
 * Densidade do uv no triângulo atingido (spec 034): √(área em uv / área em mundo) — quanto o uv muda por metro. Com a
 * largura do cone do raio no ponto, dá as derivadas do uv para filtrar texturas e padrões no acerto. Esferas: 0.
 */
fn ray_scene_uv_density(hit: RayHit) -> f32 {
    if (hit.instance == NONE) { return 0.0; }
    let inst = ray_instance_at(ray_scene_info.instanceFirst + hit.instance * RAY_INSTANCE_WORDS);
    let blas = ray_blas_a(ray_scene_info.blasFirst + inst.ids.x * RAY_BLAS_WORDS);
    if (blas.w == RAY_KIND_SPHERES) { return 0.0; }
    let tri = ray_triangle_at(ray_scene_info.triangleFirst + (blas.y + hit.primitive) * RAY_TRIANGLE_WORDS);
    let vf = ray_scene_info.vertexFirst;
    let a = ray_vertex_at(vf + tri.x * RAY_VERTEX_WORDS);
    let b = ray_vertex_at(vf + tri.y * RAY_VERTEX_WORDS);
    let c = ray_vertex_at(vf + tri.z * RAY_VERTEX_WORDS);
    let w = mat3x3f(inst.toWorld[0].xyz, inst.toWorld[1].xyz, inst.toWorld[2].xyz);
    let world = length(cross(w * (b.position.xyz - a.position.xyz), w * (c.position.xyz - a.position.xyz)));
    let du = vec2f(b.position.w - a.position.w, b.normal.w - a.normal.w);
    let dv = vec2f(c.position.w - a.position.w, c.normal.w - a.normal.w);
    let uv = abs(du.x * dv.y - du.y * dv.x);
    return select(0.0, sqrt(uv / world), world > 1e-20);
}

/** Acerto mais próximo do raio (origem, direção unitária) até `t_max`. */
fn ray_scene_hit(origin: vec3f, dir: vec3f, t_max: f32) -> RayHit {
    return ray_scene_resolve(ray_scene_trace(origin, dir, t_max, false, NONE), origin, dir);
}

/**
 * Acerto mais próximo sem a instância `exclude` (spec 034): a outra superfície no mesmo ponto — as interfaces
 * coincidentes (o vidro encostado na água) que a refração cruza juntas.
 */
fn ray_scene_hit_excluding(origin: vec3f, dir: vec3f, t_max: f32, exclude: u32) -> RayHit {
    return ray_scene_resolve(ray_scene_trace(origin, dir, t_max, false, exclude), origin, dir);
}

/**
 * O acerto mais próximo para quem junta luz (a iluminação global): como `ray_scene_hit`, sem as instâncias que emitem
 * só pelos pontos sorteados (`RAY_INSTANCE_POINT_EMITTER`: as partículas que emitem luz, spec 047) — a luz delas já
 * vem inteira pelos pontos, e cem mil esferas pequenas no caminho de cada raio custam a travessia sem dar luz a mais.
 * Os raios de sombra continuam parando nelas.
 */
fn ray_scene_gather(origin: vec3f, dir: vec3f, t_max: f32) -> RayHit {
    ray_scene_passes = RAY_INSTANCE_POINT_EMITTER;
    let hit = ray_scene_hit(origin, dir, t_max);
    ray_scene_passes = 0u;
    return hit;
}

/**
 * O acerto mais próximo sem as folhas que a luz das fontes atravessa em linha reta (`RAY_INSTANCE_LIGHT_THROUGH`): onde
 * a luz chega em linha reta depois delas.
 */
fn ray_scene_hit_past_sheets(origin: vec3f, dir: vec3f, t_max: f32) -> RayHit {
    ray_scene_passes = RAY_INSTANCE_LIGHT_THROUGH;
    let hit = ray_scene_hit(origin, dir, t_max);
    ray_scene_passes = 0u;
    return hit;
}

/** A luz das fontes atravessa a instância `instance` em linha reta (`RAY_INSTANCE_LIGHT_THROUGH`)? `NONE`: não. */
fn ray_scene_light_through(instance: u32) -> bool {
    if (instance == NONE) { return false; }
    let ids = ray_instance_ids_at(ray_scene_info.instanceFirst + instance * RAY_INSTANCE_WORDS);
    return (ids.w & RAY_INSTANCE_LIGHT_THROUGH) != 0u;
}

/**
 * A fração da luz que atravessa em linha reta a folha `instance` (`RAY_INSTANCE_LIGHT_THROUGH`; o meio na última
 * palavra dela): 1 − Fresnel dielétrico exato (não polarizado) pelo cosseno `cos_i` da luz com a normal da folha e
 * pelo índice do meio — entrando nele (`entering`: do ar para o meio) ou saindo (acima do ângulo crítico, nada) —, e
 * Beer–Lambert pelo caminho `path` (m) dentro do meio.
 */
fn ray_scene_sheet_loss(instance: u32, cos_i: f32, path: f32, entering: bool) -> vec3f {
    let medium = ray_instance_through_at(ray_scene_info.instanceFirst + instance * RAY_INSTANCE_WORDS);
    let ior = max(medium.w, 1.0);
    let eta = select(1.0 / ior, ior, entering);
    let c = clamp(cos_i, 0.0, 1.0);
    let g2 = eta * eta - 1.0 + c * c;
    var fresnel = 1.0;
    if (g2 >= 0.0) {
        let g = sqrt(g2);
        let a = (g - c) / max(g + c, 1e-12);
        let b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0);
        fresnel = 0.5 * a * a * (1.0 + b * b);
    }
    return (1.0 - fresnel) * exp(-medium.xyz * max(path, 0.0));
}

/** A instância `instance` tem material que pode emitir (spec 042, R9)? `NONE`: não. */
fn ray_scene_emitter(instance: u32) -> bool {
    if (instance == NONE) { return false; }
    let ids = ray_instance_ids_at(ray_scene_info.instanceFirst + instance * RAY_INSTANCE_WORDS);
    return (ids.w & RAY_INSTANCE_EMITTER) != 0u;
}

/** Algo bloqueia o segmento (origem, direção) até `t_max`? */
fn ray_scene_occluded(origin: vec3f, dir: vec3f, t_max: f32) -> bool {
    return ray_scene_trace(origin, dir, t_max, true, NONE).instance != NONE;
}

// ── O ponto mais perto (spec 049) ───────────────────────────────────────────────────────────────────────────────────
// A mesma hierarquia de dois níveis, descida pela distância do ponto às caixas: a de cima sobre as instâncias (caixas
// de mundo), a de baixo em espaço de objeto. A distância é a de mundo: o ponto mais perto de cada primitiva volta ao
// mundo pela matriz da instância, e a poda das caixas de objeto usa o menor alongamento da matriz como limite.

/** O ponto da caixa `[lo, hi]` mais perto de `p` — a distância até ele. */
fn ray_box_distance(p: vec3f, lo: vec3f, hi: vec3f) -> f32 {
    return length(max(max(lo - p, p - hi), vec3f(0.0)));
}

/** O ponto do triângulo `(a, b, c)` mais perto de `p` (Ericson, 5.1.5) e as baricêntricas dele (u de `b`, v de `c`). */
fn ray_closest_on_triangle(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> vec4f {
    let ab = b - a;
    let ac = c - a;
    let ap = p - a;
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if (d1 <= 0.0 && d2 <= 0.0) { return vec4f(a, 0.0); }
    let bp = p - b;
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if (d3 >= 0.0 && d4 <= d3) { return vec4f(b, 0.0); }
    let vc = d1 * d4 - d3 * d2;
    if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
        let v = d1 / (d1 - d3);
        return vec4f(a + v * ab, 0.0);
    }
    let cp = p - c;
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if (d6 >= 0.0 && d5 <= d6) { return vec4f(c, 0.0); }
    let vb = d5 * d2 - d1 * d6;
    if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
        let w = d2 / (d2 - d6);
        return vec4f(a + w * ac, 0.0);
    }
    let va = d3 * d6 - d5 * d4;
    if (va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0) {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return vec4f(b + w * (c - b), 0.0);
    }
    let denom = 1.0 / (va + vb + vc);
    return vec4f(a + ab * (vb * denom) + ac * (vc * denom), 0.0);
}

/** As baricêntricas (peso de `b`, de `c`) do ponto `q`, no plano do triângulo `(a, b, c)`. */
fn ray_barycentric_of(q: vec3f, a: vec3f, b: vec3f, c: vec3f) -> vec2f {
    let v0 = b - a;
    let v1 = c - a;
    let v2 = q - a;
    let d00 = dot(v0, v0);
    let d01 = dot(v0, v1);
    let d11 = dot(v1, v1);
    let d20 = dot(v2, v0);
    let d21 = dot(v2, v1);
    let denom = d00 * d11 - d01 * d01;
    if (abs(denom) < 1e-30) { return vec2f(0.0); }
    return vec2f((d11 * d20 - d01 * d21) / denom, (d00 * d21 - d01 * d20) / denom);
}

/** A primitiva mais perto numa hierarquia de baixo: a distância de mundo, o ponto em espaço de objeto e a primitiva. */
struct RayBlasClosest {
    distance: f32,
    point: vec3f,
    primitive: u32,
}

/** A primitiva local `prim` da hierarquia `blas` mais perto de `p_obj`: o ponto em espaço de objeto. */
fn ray_primitive_closest(blas: vec4u, prim: u32, p_obj: vec3f) -> vec3f {
    if (blas.w == RAY_KIND_SPHERES) {
        let s = ray_sphere_at(ray_scene_info.sphereFirst + (blas.y + prim) * RAY_SPHERE_WORDS);
        let d = p_obj - s.xyz;
        let len = length(d);
        return s.xyz + select(vec3f(0.0, s.w, 0.0), d / len * s.w, len > 1e-12);
    }
    let tri = ray_triangle_at(ray_scene_info.triangleFirst + (blas.y + prim) * RAY_TRIANGLE_WORDS);
    if (tri.x == NONE) { return vec3f(RAY_MISS); }
    let vf = ray_scene_info.vertexFirst;
    return ray_closest_on_triangle(p_obj, ray_vertex_position_at(vf + tri.x * RAY_VERTEX_WORDS),
        ray_vertex_position_at(vf + tri.y * RAY_VERTEX_WORDS), ray_vertex_position_at(vf + tri.z * RAY_VERTEX_WORDS)).xyz;
}

/**
 * A primitiva da hierarquia de baixo `blas` mais perto de `p_world` (`p_obj` em espaço de objeto), até `reach` de mundo.
 * `stretch` é o menor alongamento da matriz da instância (uma cota inferior da distância de mundo por unidade de
 * objeto), que poda as caixas.
 */
fn ray_blas_closest(blas: vec4u, leaf_size: u32, p_obj: vec3f, p_world: vec3f, to_world: mat4x4f, stretch: f32,
    reach: f32) -> RayBlasClosest {
    var best = RayBlasClosest(reach, vec3f(0.0), NONE);
    var stack: array<u32, RAY_STACK>;
    stack[0] = 0u;
    var sp = 1u;
    var visits = 0u;
    loop {
        if (sp == 0u || visits >= RAY_MAX_VISITS) { break; }
        visits = visits + 1u;
        sp = sp - 1u;
        let node = ray_node(blas.x, stack[sp]);
        if (ray_box_distance(p_obj, node.lo, node.hi) * stretch >= best.distance) { continue; }
        let left = node.left;
        let right = node.right;
        if ((left & RAY_LEAF) != 0u) {
            let end = min(right + leaf_size, blas.z);
            for (var p = right; p < end; p++) {
                let q = ray_primitive_closest(blas, p, p_obj);
                if (q.x == RAY_MISS) { continue; }
                let qw = (to_world * vec4f(q, 1.0)).xyz;
                let d = length(qw - p_world);
                if (d < best.distance) { best = RayBlasClosest(d, q, p); }
            }
            continue;
        }
        let ln = ray_node(blas.x, left);
        let rn = ray_node(blas.x, right);
        let dl = ray_box_distance(p_obj, ln.lo, ln.hi) * stretch;
        let dr = ray_box_distance(p_obj, rn.lo, rn.hi) * stretch;
        let near_left = dl <= dr;
        let far = select(left, right, near_left);
        let near = select(right, left, near_left);
        if (select(dl, dr, near_left) < best.distance && sp < RAY_STACK) { stack[sp] = far; sp = sp + 1u; }
        if (select(dr, dl, near_left) < best.distance && sp < RAY_STACK) { stack[sp] = near; sp = sp + 1u; }
    }
    return best;
}

/** O ponto mais perto numa cena: o acerto sem raio. `distance = RAY_MISS` sem nada a `reach` do ponto. */
struct RayClosest {
    distance: f32,
    instance: u32,
    primitive: u32,
    renderable: u32,
    bary: vec2f,
    /** O lado do ponto: 1 se o ponto está do lado da normal da face, −1 do outro. */
    face: f32,
    position: vec3f,
    normal: vec3f,
    uv: vec2f,
}

fn ray_closest_miss() -> RayClosest {
    return RayClosest(RAY_MISS, NONE, NONE, NONE, vec2f(0.0), 1.0, vec3f(0.0), vec3f(0.0, 1.0, 0.0), vec2f(0.0));
}

/**
 * O ponto das superfícies da cena mais perto de `p` (mundo, no referencial da estrutura) a menos de `reach`: a distância,
 * o ponto, a normal da face virada para `p` e a primitiva. Respeita `ray_scene_only`. As esferas dos corpos de sprites
 * também valem; os volumes, não.
 */
fn ray_scene_closest(p: vec3f, reach: f32) -> RayClosest {
    var out = ray_closest_miss();
    let count = ray_scene_info.instanceCount;
    if (count == 0u) { return out; }
    var best = reach;
    var best_instance = NONE;
    var best_prim = NONE;
    var best_point = vec3f(0.0);
    var stack: array<u32, RAY_STACK>;
    stack[0] = ray_scene_info.tlasRoot;
    var sp = 1u;
    var visits = 0u;
    loop {
        if (sp == 0u || visits >= RAY_MAX_VISITS) { break; }
        visits = visits + 1u;
        sp = sp - 1u;
        let node = ray_node(0u, stack[sp]);
        if (ray_box_distance(p, node.lo, node.hi) >= best) { continue; }
        let left = node.left;
        let right = node.right;
        if ((left & RAY_LEAF) != 0u) {
            let iw = ray_scene_info.instanceFirst + right * RAY_INSTANCE_WORDS;
            let ids = ray_instance_ids_at(iw);
            if (ids.z == RAY_KIND_VOLUME || !ray_scene_wanted(ids.y) || (ids.w & RAY_INSTANCE_SHADOW_ONLY) != 0u) {
                continue;
            }
            let bw = ray_scene_info.blasFirst + ids.x * RAY_BLAS_WORDS;
            let to_object = ray_instance_to_object_at(iw);
            let to_world = ray_matrix_at(iw + 4u);
            // O menor alongamento mundo/objeto: 1 / (norma de Frobenius de `to_object`), uma cota inferior segura.
            let frob = sqrt(dot(to_object[0].xyz, to_object[0].xyz) + dot(to_object[1].xyz, to_object[1].xyz)
                + dot(to_object[2].xyz, to_object[2].xyz));
            let stretch = 1.0 / max(frob, 1e-30);
            let p_obj = (to_object * vec4f(p, 1.0)).xyz;
            let h = ray_blas_closest(ray_blas_a(bw), max(ray_blas_b(bw).z, 1u), p_obj, p, to_world, stretch, best);
            if (h.primitive != NONE && h.distance < best) {
                best = h.distance;
                best_instance = right;
                best_prim = h.primitive;
                best_point = h.point;
            }
            continue;
        }
        let base = ray_scene_info.tlasRoot;
        let ln = ray_node(base, left);
        let rn = ray_node(base, right);
        let dl = ray_box_distance(p, ln.lo, ln.hi);
        let dr = ray_box_distance(p, rn.lo, rn.hi);
        let near_left = dl <= dr;
        let far = base + select(left, right, near_left);
        let near = base + select(right, left, near_left);
        if (select(dl, dr, near_left) < best && sp < RAY_STACK) { stack[sp] = far; sp = sp + 1u; }
        if (select(dr, dl, near_left) < best && sp < RAY_STACK) { stack[sp] = near; sp = sp + 1u; }
    }
    if (best_instance == NONE) { return out; }
    let inst = ray_instance_at(ray_scene_info.instanceFirst + best_instance * RAY_INSTANCE_WORDS);
    let blas = ray_blas_a(ray_scene_info.blasFirst + inst.ids.x * RAY_BLAS_WORDS);
    out.distance = best;
    out.instance = best_instance;
    out.primitive = best_prim;
    out.renderable = inst.ids.y;
    out.position = (inst.toWorld * vec4f(best_point, 1.0)).xyz;
    let n3 = affine_normal_of_inverse(inst.toObject);
    if (blas.w == RAY_KIND_SPHERES) {
        let s = ray_sphere_at(ray_scene_info.sphereFirst + (blas.y + best_prim) * RAY_SPHERE_WORDS);
        out.normal = normalize(n3 * (best_point - s.xyz));
        out.face = select(-1.0, 1.0, dot(out.normal, p - out.position) >= 0.0);
        return out;
    }
    let tri = ray_triangle_at(ray_scene_info.triangleFirst + (blas.y + best_prim) * RAY_TRIANGLE_WORDS);
    let vf = ray_scene_info.vertexFirst;
    let a = ray_vertex_at(vf + tri.x * RAY_VERTEX_WORDS);
    let b = ray_vertex_at(vf + tri.y * RAY_VERTEX_WORDS);
    let c = ray_vertex_at(vf + tri.z * RAY_VERTEX_WORDS);
    let bary = ray_barycentric_of(best_point, a.position.xyz, b.position.xyz, c.position.xyz);
    let w = vec3f(1.0 - bary.x - bary.y, bary.x, bary.y);
    let geometric = normalize(n3 * cross(b.position.xyz - a.position.xyz, c.position.xyz - a.position.xyz));
    out.bary = bary;
    out.face = select(-1.0, 1.0, dot(geometric, p - out.position) >= 0.0);
    out.normal = geometric * out.face;
    out.uv = vec2f(a.position.w, a.normal.w) * w.x + vec2f(b.position.w, b.normal.w) * w.y
        + vec2f(c.position.w, c.normal.w) * w.z;
    return out;
}
