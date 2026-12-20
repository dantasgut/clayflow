// As superfícies emissoras como fonte (spec 042, R9; FR-001a): a cada quadro, pontos sorteados nas superfícies das
// instâncias cujo material pode emitir (as primeiras da estrutura de raios, `ray_scene_info.emitterCount`) entram na
// onda dos acertos de quem ilumina, como acertos — o kernel de cada classe avalia o material no ponto, com a emissão
// que o grafo dá ali. Depois do material, `emitters_lights_main` fica com os pontos que emitem, juntos no começo da
// faixa: de cada um, a radiância emitida para a frente da face, a área que ele representa e a área que emite da
// instância dele — os pontos de luz do quadro, entre os quais quem ilumina escolhe (`emitters_light.wgsl`). Sem estado
// entre quadros: o ponto que se move, a malha que se deforma e a emissão que muda no tempo valem no quadro.
// As esferas das partículas que emitem luz (spec 047, T069) entram do mesmo jeito, com o mesmo orçamento de pontos
// (`emitters_sphere_point`).
// O ponto: a instância em rodízio (cada uma com a mesma parte dos pontos), um triângulo dela escolhido pela área entre
// `EMITTER_TRIANGLE_CANDIDATES` sorteados e um ponto uniforme nele; a área que ele representa é a média das áreas
// sorteadas vezes os triângulos da instância, vezes as instâncias, sobre os pontos do quadro.
// Os pontos de luz refletida (os últimos da faixa, `emitters_reflected_main`): a luz que uma fonte pontual, de foco ou
// esférica põe na superfície perto dela ilumina o resto da cena a partir de uma mancha pequena e muito clara, que o
// raio de quem junta luz só acha por acaso — com a lâmpada a 20 cm do teto, a luz rebatida de duas cenas paradas
// iguais diferia 1 % por região, e a da cena com a luz andando ficava 2 a 3 % abaixo da parada (`lights-turning`); com a
// lâmpada a 60 cm, 0,1 % e 1 %. A cada quadro, raios lançados das fontes; o ponto que cada um atinge vira um ponto de
// luz com a luz da fonte que a superfície reflete ali, e quem ilumina o escolhe como os das superfícies emissoras. A luz
// direta da fonte no acerto de um raio de quem junta leva só a parte que não cabe aos pontos
// (`light_source_ray_part`): as duas somam a luz uma vez.
// Requer: WORKGROUP_SIZE, NONE, random, color, octahedral, basis, sampling, ray_scene, ray_hit, ray_wave, closure_eval,
// gi_shade, lights, LIGHT_LIMIT, light_incoming, light_transmission, StandardMaterial, EMITTER_POINTS_LIMIT e, de quem
// ilumina, `emitter_points_first`, `emitter_points_count`, `emitter_points_reflected`, `emitter_points_lights`,
// `emitter_points_reach`, `emitter_points_frame`, `emitter_points_time`, `emitter_points_begin`, `emitter_then_first`,
// `emitter_then_count` e `emitter_then_age`.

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

/** Esferas sorteadas por ponto: uma fica, na proporção da luz que emite (a luminância vezes a área). */
const EMITTER_SPHERE_CANDIDATES: u32 = 4u;

/**
 * O ponto de uma instância de esferas que emitem luz (as partículas de um corpo; spec 047, T069) no índice `w` da
 * onda: uma esfera escolhida entre `EMITTER_SPHERE_CANDIDATES` sorteadas, na proporção da potência dela (a luminância
 * da radiância vezes o quadrado do raio — a brasa que esfriou quase não é sorteada), e um ponto uniforme na superfície
 * dela. A área que o ponto representa: a da esfera, vezes as esferas da instância e a parte dos pontos que cabe à
 * instância (`share`), corrigida pela escolha (a média das potências sorteadas sobre a da escolhida). A radiância é a
 * da esfera na estrutura de raios (`ray_gather_spheres.wgsl`): o registro entra na onda já avaliado, com ela. A
 * instância emite só pelos pontos (`RAY_INSTANCE_POINT_EMITTER`; a marca em `payload.z`): os raios de quem junta luz
 * passam por ela, e o peso dos pontos dela é inteiro.
 */
fn emitters_sphere_point(w: u32, k: u32, inst: RayInstance, blas: vec4u, share: f32, state: ptr<function, u32>) {
    var chosen = vec4f(0.0);
    var radiance = vec3f(0.0);
    var power = 0.0;
    var total = 0.0;
    for (var c = 0u; c < EMITTER_SPHERE_CANDIDATES; c++) {
        let word = ray_scene_info.sphereFirst + (blas.y + random_next(state) % blas.z) * RAY_SPHERE_WORDS;
        let s = ray_sphere_at(word);
        let e = ray_sphere_at(word + 1u).rgb;
        let p = luminance(e) * s.w * s.w;
        total += p;
        let u = random_unit(random_next(state));
        if (p > 0.0 && u * total < p) {
            chosen = s;
            radiance = e;
            power = p;
        }
    }
    if (!(power > 0.0)) {
        ray_wave_put_empty(w, vec4f(0.0));
        return;
    }
    let direction = sample_sphere(vec2f(random_unit(random_next(state)), random_unit(random_next(state))));
    let position = (inst.toWorld * vec4f(chosen.xyz + chosen.w * direction, 1.0)).xyz;
    let normal = normalize(affine_normal_of_inverse(inst.toObject) * direction);
    // A área em mundo: o raio pela escala da instância (uniforme nos sprites).
    let radius = chosen.w * length(inst.toWorld[0].xyz);
    let area = 4.0 * PI * radius * radius * f32(blas.z) * share * (total / f32(EMITTER_SPHERE_CANDIDATES)) / power;
    let m = StandardMaterial(vec4f(inst.material0.rgb, 1.0), inst.material0.w, bitcast<f32>(inst.material1.x), 0.0, 0.0);
    ray_wave_put_glowing(w, 0u, inst.material1.y, position, normal, vec2f(0.0), emitter_points_time(), 0.0, 0.0, m,
        radiance, vec4f(area, f32(k), 1.0, 0.0), array<vec4f, 2>(vec4f(0.0), vec4f(0.0)));
    ray_wave_tag(w, pack2x16snorm(oct_encode(normal)));
}

/** Um ponto por invocação, no índice dele na onda. */
@compute @workgroup_size(WORKGROUP_SIZE)
fn emitters_points_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let r = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // Os das superfícies emissoras: os primeiros da faixa (os de luz refletida vêm depois).
    let points = emitter_points_count() - emitter_points_reflected();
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
    if ((inst.ids.w & RAY_INSTANCE_EMITTER) == 0u || blas.w == RAY_KIND_VOLUME || blas.z == 0u) {
        ray_wave_put_empty(w, vec4f(0.0));
        return;
    }
    var state = random_seed(RANDOM_STREAM_EMITTERS, r, frame);
    if (blas.w == RAY_KIND_SPHERES) {
        emitters_sphere_point(w, k, inst, blas, f32(emitters) / f32(points), &state);
        return;
    }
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
        0.0, m, vec4f(area, f32(k), 0.0, 0.0), array<vec4f, 2>(vec4f(0.0), vec4f(0.0)));
    // A normal da face (o lado que emite) na etiqueta do registro.
    ray_wave_tag(w, pack2x16snorm(oct_encode(geometric)));
}

/**
 * O ponto de luz refletida `r` do quadro `frame` da série no índice `w` da onda: a fonte em rodízio entre as do pool
 * (cada uma com a mesma parte dos pontos; a que não reflete por pontos, `light_source_reflects`, deixa os dela vazios),
 * uma direção uniforme a partir do centro dela — na esfera inteira, ou no cone de fora da de foco — e o primeiro acerto
 * do raio, pela face da frente. Na carga: o ângulo sólido do raio vezes o quadrado da distância ao centro (a área que o
 * ponto representa, vista da fonte) e a fonte (−1 − o índice dela). O rodízio e a direção só dependem de `r` e de
 * `frame`: com o quadro de então, o mesmo raio sai da fonte como ela está agora.
 */
fn emitters_reflected_put(w: u32, r: u32, frame: u32) {
    emitter_points_begin(w);
    let reflected = emitter_points_reflected();
    let count = min(min(emitter_points_lights(), arrayLength(&lights)), LIGHT_LIMIT);
    if (count == 0u) {
        ray_wave_put_empty(w, vec4f(0.0));
        return;
    }
    let i = (r + pcg_hash(frame ^ 0x2545f491u) % count) % count;
    let light = lights[i];
    if (!light_source_reflects(light) || light.intensity <= 0.0) {
        ray_wave_put_empty(w, vec4f(0.0));
        return;
    }
    // As direções dos pontos de cada fonte cobrem a esfera por igual (a sequência R2 pelo ponto da fonte, deslocada
    // por fonte e quadro): com direções independentes, a parte dos pontos que caía na mancha clara perto da fonte
    // variava de um quadro para o outro, e a luz de todos os que os juntam subia e descia junto.
    var state = random_seed(RANDOM_STREAM_EMITTERS, 0x80000000u | i, frame);
    let turn = vec2f(random_unit(random_next(&state)), random_unit(random_next(&state)));
    let u = fract(vec2f(0.7548776662, 0.5698402910) * f32(r / count + 1u) + turn);
    var dir = sample_sphere(u);
    var solid = 2.0 * TAU;
    if (light.kind == 2u) {
        let cos_out = cos(light.cones.y);
        dir = basis_duff(normalize(light.direction.xyz)) * sample_cone(u, cos_out);
        solid = TAU * (1.0 - cos_out);
    }
    // A fonte com raio: o raio parte da superfície dela.
    let radius = select(0.0, light.source.x, light_source_shape(light) != LIGHT_SHAPE_NONE);
    var reach = emitter_points_reach();
    if (light.range > 0.0) { reach = min(reach, light.range); }
    let hit = ray_scene_hit(light.position.xyz + dir * radius, dir, reach);
    if (hit.t >= reach || hit.face < 0.0) {
        ray_wave_put_empty(w, vec4f(0.0));
        return;
    }
    let s = ray_hit_surface(hit, emitter_points_time(), 0.0);
    let dist = hit.t + radius;
    let area = solid * dist * dist * f32(count) / f32(reflected);
    ray_wave_put_surface(w, s.index, s.slot, s.sample.frame_position, s.sample.normal, s.sample.uv,
        emitter_points_time(), 0.0, 0.0, s.material, vec4f(area, -1.0 - f32(i), 0.0, 0.0), array<vec4f, 2>(s.sample.attributes0, s.sample.attributes1));
    // O lado de onde a luz chega (o que reflete) na etiqueta do registro.
    ray_wave_tag(w, pack2x16snorm(oct_encode(select(-s.sample.normal, s.sample.normal, dot(s.sample.normal, dir) < 0.0))));
}

/** Um ponto de luz refletida do quadro por invocação, no índice dele na onda (os últimos da faixa dos pontos). */
@compute @workgroup_size(WORKGROUP_SIZE)
fn emitters_reflected_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let r = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let reflected = emitter_points_reflected();
    if (r >= reflected) { return; }
    emitters_reflected_put(emitter_points_first() + emitter_points_count() - reflected + r, r, emitter_points_frame());
}

/**
 * Os pontos de luz refletida de então (spec 042), um por invocação, com uma luz mudando e a cena parada: os raios do
 * quadro de há `emitter_then_age` quadros, lançados de novo das fontes como estão agora — o ponto de luz que um raio
 * guardado escolheu então, com a luz de agora (`emitter_gather_then`).
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn emitters_then_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let q = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (q >= emitter_then_count()) { return; }
    emitters_reflected_put(emitter_then_first() + q, q, emitter_points_frame() - emitter_then_age());
}

/** A luz de um ponto de luz refletida: a radiância, a área que ele representa (0: sem luz) e a área da mancha da fonte. */
struct EmitterReflected {
    radiance: vec3f,
    area: f32,
    width: f32,
}

/**
 * A luz do ponto de luz refletida no registro `at` da onda, depois do material: a radiância é a luz da fonte que a
 * superfície reflete ali (a que chega do centro dela, pelo meio que atravessa; a sombra é a do raio que o achou), pelos
 * fatores da luz rebatida do fechamento; a área, a vista da fonte pelo cosseno na superfície; a da mancha que a fonte
 * ilumina a essa distância, π · dist² (o peso entre os pontos e o raio que atinge a superfície,
 * `light_source_ray_part`).
 */
fn emitters_reflected_light(at: u32) -> EmitterReflected {
    var out: EmitterReflected;
    let h = ray_wave_entries[at].hit;
    if (h.cls == NONE || h.payload.y >= 0.0) { return out; }
    let i = u32(-h.payload.y - 1.0);
    let face = oct_decode(unpack2x16snorm(h.ray));
    let inc = light_incoming(lights[i], h.position);
    let cos_there = dot(face, inc.l);
    if (cos_there <= 1e-3) { return out; }
    let f = gi_shade_factors(ray_wave_entries[at].closure, h.normal, face);
    out.radiance = f.front * inc.radiance * light_transmission(i, h.position) * (cos_there / PI);
    out.area = h.payload.x / cos_there;
    out.width = PI * inc.dist * inc.dist;
    return out;
}

/** A área que emite de cada instância no quadro: a soma das áreas dos pontos dela que emitem. */
var<private> emitter_areas: array<f32, EMITTER_POINTS_LIMIT>;

/**
 * Depois do material: os pontos que emitem viram os pontos de luz do quadro, juntos no começo da faixa (os de material
 * que não emite ali ficam de fora: quem ilumina não gasta candidatos com eles) — a radiância emitida para a frente da
 * face e a área que o ponto representa em `albedo`, a área que emite da instância dele em `width`. O ponto de luz
 * refletida (a fonte na carga): a radiância é a luz da fonte que a superfície reflete ali (a que chega do centro dela,
 * pelo meio que atravessa; a sombra é a do raio que o achou), pelos fatores da luz rebatida do fechamento; a área, a
 * vista da fonte pelo cosseno na superfície; em `width`, a área π · dist² da mancha que a fonte ilumina a essa distância
 * (o peso entre os pontos e o raio que atinge a superfície, `light_source_ray_part`). Nos primeiros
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
        var radiance = vec3f(0.0);
        var area = h.payload.x;
        // Em `uv` (livre depois do material), o índice do ponto de luz refletida entre os do quadro, + 1; 0 no de
        // superfície emissora: quem o escolhe guarda-o, e o acerto guardado o recalcula (`emitter_gather_then`).
        h.uv = vec2f(0.0);
        if (h.payload.y < 0.0) {
            let lit = emitters_reflected_light(first + r);
            radiance = lit.radiance;
            area = lit.area;
            h.width = lit.width;
            h.uv = vec2f(f32(r + emitter_points_reflected() - points) + 1.0, 0.0);
        } else {
            radiance = max(closure_emitted(ray_wave_entries[first + r].closure, h.normal, face), vec3f(0.0));
        }
        if (luminance(radiance) * area <= 0.0) { continue; }
        if (h.payload.y >= 0.0) {
            let k = u32(h.payload.y);
            // As esferas das partículas emitem só pelos pontos (a marca na carga): sem área para o peso do raio.
            if (k < EMITTER_POINTS_LIMIT && h.payload.z == 0.0) { emitter_areas[k] += area; }
        }
        h.albedo = vec4f(radiance, area);
        ray_wave_entries[first + live].hit = h;
        live++;
    }
    // A área que emite da instância de cada ponto de luz (0 na instância além da tabela: a luz dela vem só dos pontos).
    // O de luz refletida já tem a da mancha dele.
    for (var i = 0u; i < EMITTER_POINTS_LIMIT; i++) {
        if (i >= live) { break; }
        if (ray_wave_entries[first + i].hit.payload.y < 0.0) { continue; }
        let k = u32(ray_wave_entries[first + i].hit.payload.y);
        var area = 0.0;
        if (k < EMITTER_POINTS_LIMIT) { area = emitter_areas[k]; }
        ray_wave_entries[first + i].hit.width = area;
    }
    for (var k = 0u; k < EMITTER_POINTS_LIMIT; k++) {
        if (k >= points) { break; }
        ray_wave_entries[first + k].hit.payload = vec4f(f32(live), 0.0, emitter_areas[k], 0.0);
    }
    // Os pontos de luz refletida de então, no lugar (sem juntar: o acerto guardado os lê pelo índice de então).
    let then = emitter_then_count();
    for (var q = 0u; q < EMITTER_POINTS_LIMIT; q++) {
        if (q >= then) { break; }
        let at = emitter_then_first() + q;
        let lit = emitters_reflected_light(at);
        ray_wave_entries[at].hit.albedo = vec4f(lit.radiance, lit.area);
        ray_wave_entries[at].hit.width = lit.width;
    }
}
