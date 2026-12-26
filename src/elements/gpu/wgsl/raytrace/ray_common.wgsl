// Estrutura de raios (spec 033, R1): constantes e funções comuns à construção e à consulta — tipos de primitiva, a
// marca de folha dos nós, código de Morton de 30 bits, codificação ordenada de floats (mínimo e máximo atômicos) e as
// interseções raio–caixa (lâminas), raio–triângulo (Möller–Trumbore, dos dois lados) e raio–esfera. A referência de CPU
// é `elements/raytrace/reference/bvh.ts`.
// Requer: NONE.

/** Bit da folha no filho esquerdo de um nó (`lo.w`). */
const RAY_LEAF: u32 = 0x80000000u;
/** Hierarquia de triângulos (malhas, superfícies, grafos). */
const RAY_KIND_TRIANGLES: u32 = 0u;
/** Hierarquia de esferas (partículas de sprite). */
const RAY_KIND_SPHERES: u32 = 1u;
/** Volume de campo (fluido por campo de distância, meio participante). */
const RAY_KIND_VOLUME: u32 = 2u;
/** Palavras `vec4u` por elemento nos pools da estrutura (os `RAY_WORDS` do TypeScript). */
const RAY_VERTEX_WORDS: u32 = 2u;
const RAY_TRIANGLE_WORDS: u32 = 1u;
const RAY_SPHERE_WORDS: u32 = 2u;
const RAY_NODE_WORDS: u32 = 2u;
const RAY_BLAS_WORDS: u32 = 2u;
const RAY_INSTANCE_WORDS: u32 = 12u;
/** Marca da instância (`ids.w`): o material não projeta sombra — os raios de sombra passam por ela (spec 042, T084). */
const RAY_INSTANCE_NO_SHADOW: u32 = 0x20000000u;
/**
 * Marca da instância (`ids.w`): só tapa luz — os raios de sombra a atingem, os outros passam por ela (spec 042, T084: o
 * arame com `castsShadow`, que projeta como a malha cheia e não é uma superfície para o reflexo nem para a refração).
 */
const RAY_INSTANCE_SHADOW_ONLY: u32 = 0x10000000u;
/**
 * Marca da instância (`ids.w`): o material dela pode emitir (spec 042, R9). Essas instâncias são as primeiras
 * (`ray_scene_info.emitterCount`); quem sorteia pontos nas superfícies emissoras percorre só elas.
 */
const RAY_INSTANCE_EMITTER: u32 = 0x08000000u;
// A instância emite só pelos pontos sorteados (spec 047, T074: as esferas das partículas que emitem luz — pequenas e
// muitas): os raios de quem junta luz passam por ela (`ray_scene_gather`), e a luz dela chega inteira pelos pontos.
const RAY_INSTANCE_POINT_EMITTER: u32 = 0x04000000u;
/**
 * Marca da instância (`ids.w`): a luz das fontes a atravessa em linha reta (spec 050: a folha de água ampla, a função
 * `material` com `straightLight`). Leva também `RAY_INSTANCE_NO_SHADOW`; quem ilumina um ponto do outro lado aplica a
 * perda da travessia (`ray_light_through`: o meio na última palavra da instância).
 */
const RAY_INSTANCE_LIGHT_THROUGH: u32 = 0x02000000u;
/** Distância de "sem acerto". */
const RAY_MISS: f32 = 3.0e38;

/**
 * Código de 30 bits de um ponto normalizado em [0, 1]³ numa caixa de lados `extent`: cada bit divide ao meio o eixo em
 * que a célula ainda é maior (num cubo, o código de Morton: x, y, z intercalados). Numa caixa achatada — um terreno ou um mar
 * de quilômetros com metros de altura — os bits vão para os eixos largos, e as primitivas pequenas de perto da vista
 * não caem todas na mesma célula.
 */
fn ray_morton_fit(p: vec3f, extent: vec3f) -> u32 {
    var q = clamp(p, vec3f(0.0), vec3f(0.99999994));
    var size = extent;
    var code = 0u;
    for (var b = 0u; b < 30u; b++) {
        var axis = 0u;
        if (size.y > size[axis]) { axis = 1u; }
        if (size.z > size[axis]) { axis = 2u; }
        let twice = q[axis] * 2.0;
        let bit = floor(twice);
        q[axis] = twice - bit;
        size[axis] *= 0.5;
        code = (code << 1u) | u32(bit);
    }
    return code;
}

/** Float → u32 com a mesma ordem (para `atomicMin`/`atomicMax`). */
fn ray_order_f32(x: f32) -> u32 {
    let b = bitcast<u32>(x);
    return select(b ^ 0x80000000u, ~b, (b & 0x80000000u) != 0u);
}

/** Inverso de `ray_order_f32`. */
fn ray_unorder_f32(u: u32) -> f32 {
    return bitcast<f32>(select(~u, u ^ 0x80000000u, (u & 0x80000000u) != 0u));
}

/**
 * O inverso da direção do raio para `ray_box`, finito: o componente nulo vira ±1e30 em vez de infinito. Com infinito,
 * o raio paralelo a um eixo que passa exatamente na face de uma caixa (um raio vertical sobre um vértice de uma malha
 * em grade) dava 0 × ∞ nas lâminas, e a caixa era perdida.
 */
fn ray_inverse(d: vec3f) -> vec3f {
    let safe = select(d, select(vec3f(1e-30), vec3f(-1e-30), d < vec3f(0.0)), abs(d) < vec3f(1e-30));
    return 1.0 / safe;
}

/**
 * Entrada do raio na caixa em [0, t_max], ou `RAY_MISS`. A caixa vazia (mínimo > máximo: o triângulo vazio de uma malha
 * com a contagem na GPU, a partícula morta, e os nós só com eles) nunca é atingida — pelas lâminas ela daria [−∞, +∞] e
 * todo raio desceria pela parte vazia da hierarquia (spec 011, T115: a malha adaptativa abaixo do nível máximo).
 */
fn ray_box(origin: vec3f, inv_dir: vec3f, lo: vec3f, hi: vec3f, t_max: f32) -> f32 {
    let a = (lo - origin) * inv_dir;
    let b = (hi - origin) * inv_dir;
    let t0 = max(max(min(a.x, b.x), min(a.y, b.y)), max(min(a.z, b.z), 0.0));
    let t1 = min(min(max(a.x, b.x), max(a.y, b.y)), min(max(a.z, b.z), t_max));
    return select(RAY_MISS, t0, t0 <= t1 && lo.x <= hi.x);
}

/** Nó da hierarquia: caixas e filhos (na folha: `RAY_LEAF` | posição, primeira primitiva). */
struct RayNode {
    lo: vec3f,
    left: u32,
    hi: vec3f,
    right: u32,
}

/** Nó das duas palavras `a`, `b`. */
fn ray_node_words(a: vec4u, b: vec4u) -> RayNode {
    return RayNode(bitcast<vec3f>(a.xyz), a.w, bitcast<vec3f>(b.xyz), b.w);
}

/** Raio–triângulo dos dois lados: (t, u, v) com t > 0 e < t_max, ou t = `RAY_MISS`. */
fn ray_triangle(origin: vec3f, dir: vec3f, a: vec3f, b: vec3f, c: vec3f, t_max: f32) -> vec3f {
    let e1 = b - a;
    let e2 = c - a;
    let p = cross(dir, e2);
    let det = dot(e1, p);
    if (abs(det) < 1e-20) { return vec3f(RAY_MISS, 0.0, 0.0); }
    let inv = 1.0 / det;
    let s = origin - a;
    let u = dot(s, p) * inv;
    let q = cross(s, e1);
    let v = dot(dir, q) * inv;
    let t = dot(e2, q) * inv;
    let inside = u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > 0.0 && t < t_max;
    return select(vec3f(RAY_MISS, 0.0, 0.0), vec3f(t, u, v), inside);
}

/** Raio–esfera: a primeira distância positiva < t_max, ou `RAY_MISS` (direção não necessariamente unitária). */
fn ray_sphere(origin: vec3f, dir: vec3f, center: vec3f, radius: f32, t_max: f32) -> f32 {
    let oc = origin - center;
    let a = dot(dir, dir);
    let b = dot(oc, dir);
    let c = dot(oc, oc) - radius * radius;
    let disc = b * b - a * c;
    if (disc < 0.0) { return RAY_MISS; }
    let s = sqrt(disc);
    let t0 = (-b - s) / a;
    let t1 = (-b + s) / a;
    if (t0 > 0.0 && t0 < t_max) { return t0; }
    if (t1 > 0.0 && t1 < t_max) { return t1; }
    return RAY_MISS;
}
