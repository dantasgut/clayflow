// As superfícies emissoras como fonte (spec 042, R9; FR-001a): a cada quadro, pontos sorteados nas superfícies das
// instâncias cujo material pode emitir (as primeiras da estrutura de raios, `ray_scene_info.emitterCount`) entram na
// onda dos acertos de quem ilumina, como acertos — o kernel de cada classe avalia o material no ponto, com a emissão
// que o grafo dá ali. Depois do material, `emitters_lights_main` fica com os pontos que emitem, juntos no começo da
// faixa: de cada um, a radiância emitida para a frente da face, a área que ele representa e a área que emite da
// instância dele — os pontos de luz do quadro, entre os quais quem ilumina escolhe (`emitters_light.wgsl`). Sem estado
// entre quadros: o ponto que se move, a malha que se deforma e a emissão que muda no tempo valem no quadro.
// O ponto: a instância em rodízio (cada uma com a mesma parte dos pontos), um triângulo dela escolhido pela área entre
// `EMITTER_TRIANGLE_CANDIDATES` sorteados e um ponto uniforme nele; a área que ele representa é a média das áreas
// sorteadas vezes os triângulos da instância, vezes as instâncias, sobre os pontos do quadro.
// Requer: WORKGROUP_SIZE, NONE, random, color, octahedral, ray_scene, ray_wave, closure_eval, StandardMaterial,
// EMITTER_POINTS_LIMIT e, de quem ilumina, `emitter_points_first`, `emitter_points_count`, `emitter_points_frame`,
// `emitter_points_time` e `emitter_points_begin`.

/** Triângulos sorteados por ponto: um fica, na proporção da área. */
const EMITTER_TRIANGLE_CANDIDATES: u32 = 4u;

/** Um triângulo de uma instância: os vértices (espaço de objeto) e a área em mundo (0: vazio). */
struct EmitterTriangle {
    a: RayVertex,
    b: RayVertex,
    c: RayVertex,
    area: f32,
}

fn emitter_triangle(inst: RayInstance, blas: vec4u, prim: u32) -> EmitterTriangle {
    var t: EmitterTriangle;
    let tri = ray_triangle_at(ray_scene_info.triangleFirst + (blas.y + prim) * RAY_TRIANGLE_WORDS);
    if (tri.x == NONE) { return t; }
    let vf = ray_scene_info.vertexFirst;
    t.a = ray_vertex_at(vf + tri.x * RAY_VERTEX_WORDS);
    t.b = ray_vertex_at(vf + tri.y * RAY_VERTEX_WORDS);
    t.c = ray_vertex_at(vf + tri.z * RAY_VERTEX_WORDS);
    let w = mat3x3f(inst.toWorld[0].xyz, inst.toWorld[1].xyz, inst.toWorld[2].xyz);
    t.area = 0.5 * length(cross(w * (t.b.position.xyz - t.a.position.xyz), w * (t.c.position.xyz - t.a.position.xyz)));
    return t;
}

/** Um ponto por invocação, no índice dele na onda. */
@compute @workgroup_size(WORKGROUP_SIZE)
fn emitters_points_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let r = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let points = emitter_points_count();
    if (r >= points) { return; }
    let w = emitter_points_first() + r;
    emitter_points_begin(w);
    let emitters = ray_scene_info.emitterCount;
    if (emitters == 0u) {
        ray_wave_put_empty(w, vec4f(0.0));
        return;
    }
    // A instância em rodízio, com o começo sorteado no quadro: com menos instâncias que pontos, todas no quadro, cada
    // uma com a mesma parte; com mais, uma janela delas (cada uma com a mesma chance).
    let frame = emitter_points_frame();
    let k = (r + pcg_hash(frame ^ 0x5bd1e995u) % emitters) % emitters;
    let inst = ray_instance_at(ray_scene_info.instanceFirst + k * RAY_INSTANCE_WORDS);
    let blas = ray_blas_a(ray_scene_info.blasFirst + inst.ids.x * RAY_BLAS_WORDS);
    if ((inst.ids.w & RAY_INSTANCE_EMITTER) == 0u || blas.w != RAY_KIND_TRIANGLES || blas.z == 0u) {
        ray_wave_put_empty(w, vec4f(0.0));
        return;
    }
    var state = random_seed(RANDOM_STREAM_EMITTERS, r, frame);
    var chosen: EmitterTriangle;
    var total = 0.0;
    for (var c = 0u; c < EMITTER_TRIANGLE_CANDIDATES; c++) {
        let t = emitter_triangle(inst, blas, random_next(&state) % blas.z);
        total += t.area;
        let u = random_unit(random_next(&state));
        if (t.area > 0.0 && u * total < t.area) { chosen = t; }
    }
    if (total <= 0.0 || chosen.area <= 0.0) {
        ray_wave_put_empty(w, vec4f(0.0));
        return;
    }
    // A área que o ponto representa: a da instância (a média das sorteadas vezes os triângulos) pela parte dos pontos
    // do quadro que cabe a cada instância.
    let area = total / f32(EMITTER_TRIANGLE_CANDIDATES) * f32(blas.z) * f32(emitters) / f32(points);
    // O ponto uniforme no triângulo.
    let su = sqrt(random_unit(random_next(&state)));
    let sv = random_unit(random_next(&state));
    let bary = vec3f(1.0 - su, su * (1.0 - sv), su * sv);
    let local = chosen.a.position.xyz * bary.x + chosen.b.position.xyz * bary.y + chosen.c.position.xyz * bary.z;
    let position = (inst.toWorld * vec4f(local, 1.0)).xyz;
    // As normais em mundo pela transposta da inversa, como no acerto de um raio (`ray_scene_resolve`).
    let n3 = affine_normal_of_inverse(inst.toObject);
    let geometric = normalize(n3 * cross(chosen.b.position.xyz - chosen.a.position.xyz,
        chosen.c.position.xyz - chosen.a.position.xyz));
    let shading = chosen.a.normal.xyz * bary.x + chosen.b.normal.xyz * bary.y + chosen.c.normal.xyz * bary.z;
    let normal = select(geometric, normalize(n3 * shading), dot(shading, shading) > 1e-12);
    let uv = vec2f(chosen.a.position.w, chosen.a.normal.w) * bary.x + vec2f(chosen.b.position.w, chosen.b.normal.w) * bary.y
        + vec2f(chosen.c.position.w, chosen.c.normal.w) * bary.z;
    let m = StandardMaterial(vec4f(inst.material0.rgb, 1.0), inst.material0.w, bitcast<f32>(inst.material1.x), 0.0, 0.0);
    // Na carga: a área do ponto e a instância dele.
    ray_wave_put_surface(w, inst.ids.w & 0xFFFFu, inst.material1.y, position, normal, uv, emitter_points_time(), 0.0,
        0.0, m, vec4f(area, f32(k), 0.0, 0.0));
    // A normal da face (o lado que emite) na etiqueta do registro.
    ray_wave_tag(w, pack2x16snorm(oct_encode(geometric)));
}

/** A área que emite de cada instância no quadro: a soma das áreas dos pontos dela que emitem. */
var<private> emitter_areas: array<f32, EMITTER_POINTS_LIMIT>;

/**
 * Depois do material: os pontos que emitem viram os pontos de luz do quadro, juntos no começo da faixa (os de material
 * que não emite ali ficam de fora: quem ilumina não gasta candidatos com eles) — a radiância emitida para a frente da
 * face e a área que o ponto representa em `albedo`, a área que emite da instância dele em `width`. Nos primeiros
 * registros, a tabela de quem ilumina: a contagem dos pontos de luz em `payload.x` e, no registro `k`, a área que emite
 * da instância `k` em `payload.z` (o peso entre os pontos e o raio que atinge a superfície, `emitter_sampled_weight`).
 * Uma invocação percorre os pontos em ordem (o teto é `EMITTER_POINTS_LIMIT`); o registro de destino nunca passa do
 * lido.
 */
@compute @workgroup_size(1)
fn emitters_lights_main() {
    let first = emitter_points_first();
    let points = min(emitter_points_count(), EMITTER_POINTS_LIMIT);
    var live = 0u;
    for (var r = 0u; r < EMITTER_POINTS_LIMIT; r++) {
        if (r >= points) { break; }
        var h = ray_wave_entries[first + r].hit;
        if (h.cls == NONE) { continue; }
        let face = oct_decode(unpack2x16snorm(h.ray));
        let radiance = max(closure_emitted(ray_wave_entries[first + r].closure, h.normal, face), vec3f(0.0));
        let area = h.payload.x;
        if (luminance(radiance) * area <= 0.0) { continue; }
        let k = u32(h.payload.y);
        if (k < EMITTER_POINTS_LIMIT) { emitter_areas[k] += area; }
        h.albedo = vec4f(radiance, area);
        ray_wave_entries[first + live].hit = h;
        live++;
    }
    // A área que emite da instância de cada ponto de luz (0 na instância além da tabela: a luz dela vem só dos pontos).
    for (var i = 0u; i < EMITTER_POINTS_LIMIT; i++) {
        if (i >= live) { break; }
        let k = u32(ray_wave_entries[first + i].hit.payload.y);
        var area = 0.0;
        if (k < EMITTER_POINTS_LIMIT) { area = emitter_areas[k]; }
        ray_wave_entries[first + i].hit.width = area;
    }
    for (var k = 0u; k < EMITTER_POINTS_LIMIT; k++) {
        if (k >= points) { break; }
        ray_wave_entries[first + k].hit.payload = vec4f(f32(live), 0.0, emitter_areas[k], 0.0);
    }
}
