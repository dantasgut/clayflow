// O traçado da sombra das luzes de área (spec 013, R5): por texel da meia resolução, um pixel do bloco 2 × 2 (o da vez no
// quadro), o ponto de mundo dele pela profundidade da cena e, para cada luz de área com sombra, `AS_RAYS` raios a pontos
// sorteados nela — a fração dos que chegam (as quatro primeiras luzes em `as_traced_out`, as outras em `as_traced_b_out`). O ponto fica em `as_point_out` (w = 1; sem superfície, −1).
// Requer: view_space, random, cameras, lights, ray_scene, asp (parâmetros), area_shadow_depth (a profundidade da cena).

/** Raios por texel e por luz a cada quadro, na fonte larga vista do ponto. */
const AS_RAYS: u32 = 4u;
/**
 * O ângulo sólido (sr) a partir do qual a fonte leva os `AS_RAYS` raios: abaixo dele (um disco de 3° de raio) a penumbra
 * é estreita e um raio por quadro a um ponto sorteado da fonte inteira basta — a média no tempo e o filtro a fecham.
 */
const AS_WIDE: f32 = 0.01;

/** O pixel do bloco 2 × 2 traçado no quadro `frame`: os quatro em quatro quadros. */
fn as_block_pixel(frame: u32) -> vec2i {
    let t = frame & 3u;
    return vec2i(i32(t & 1u), i32((t >> 1u) ^ (t & 1u)));
}

/**
 * O ponto de mundo que a profundidade `depth` do pixel `px` guarda. A cena é desenhada com o deslocamento da amostra do
 * antisserrilhado (`jitter`, em NDC): o centro do pixel no desenho é o ponto `ndc − jitter` da projeção sem deslocamento.
 * Sem tirar o deslocamento, num chão visto em ângulo rasante o ponto caía abaixo da superfície e ela tapava os raios.
 */
fn as_world(px: vec2i, size: vec2f, depth: f32) -> vec3f {
    let cam = cameras[active_camera.slot];
    let h = cam.inverseUnjitteredViewProjection * vec4f(pixel_to_ndc(vec2f(px) + 0.5, size) - cam.jitter.xy, depth, 1.0);
    return h.xyz / h.w;
}

/** A diferença de posição ao vizinho do eixo `axis` do lado em que a profundidade muda menos (o da mesma superfície). */
fn as_tangent(px: vec2i, axis: vec2i, full: vec2i, size: vec2f, p: vec3f, depth: f32) -> vec3f {
    let a = clamp(px + axis, vec2i(0), full - 1);
    let b = clamp(px - axis, vec2i(0), full - 1);
    let da = area_shadow_depth(a);
    let db = area_shadow_depth(b);
    if (abs(da - depth) <= abs(db - depth)) { return as_world(a, size, da) - p; }
    return p - as_world(b, size, db);
}

@compute @workgroup_size(8, 8)
fn area_shadow_trace_main(@builtin(global_invocation_id) gid: vec3u) {
    let dim = textureDimensions(as_traced_out);
    if (gid.x >= dim.x || gid.y >= dim.y) { return; }
    let q = vec2i(gid.xy);
    let full = vec2i(area_shadow_depth_size());
    let size = vec2f(full);
    let px = min(q * 2 + as_block_pixel(time.frame), full - 1);
    let depth = area_shadow_depth(px);
    if (depth >= 1.0) {
        textureStore(as_traced_out, q, vec4f(1.0));
        if (asp.count > 4u) { textureStore(as_traced_b_out, q, vec4f(1.0)); }
        textureStore(as_point_out, q, vec4f(0.0, 0.0, 0.0, -1.0));
        return;
    }
    let cam = cameras[active_camera.slot];
    let p = as_world(px, size, depth);
    let to_eye = cam.position.xyz - p;
    let far = length(to_eye);
    // A normal da superfície pelos vizinhos da profundidade, do lado da câmera.
    var n = cross(as_tangent(px, vec2i(1, 0), full, size, p, depth), as_tangent(px, vec2i(0, 1), full, size, p, depth));
    let nl = length(n);
    n = select(to_eye / max(far, 1e-9), n / max(nl, 1e-30), nl > 0.0);
    if (dot(n, to_eye) < 0.0) { n = -n; }
    let origin = p + n * (1.0e-3 * far + 1.0e-5);
    // As luzes em dois jogos de quatro canais: as quatro primeiras e as outras (`asp.lights_b`).
    var visible = array<vec4f, 2>(vec4f(1.0), vec4f(1.0));
    let index = u32(px.y) * u32(full.x) + u32(px.x);
    for (var c = 0u; c < 8u; c++) {
        if (c >= asp.count) { break; }
        var slot = asp.lights[c & 3u];
        if (c >= 4u) { slot = asp.lights_b[c & 3u]; }
        let light = lights[slot];
        let centre = light.position.xyz;
        let ln = normalize(light.direction.xyz);
        // Atrás do lado que emite (o retângulo e o disco): a luz não chega de qualquer modo.
        if (light_source_shape(light) != LIGHT_SHAPE_SPHERE && dot(p - centre, ln) <= 0.0) { continue; }
        // O ponto da fonte: o sorteio do pixel avançado a cada quadro pela sequência R2 (as amostras de quadros
        // seguidos cobrem o retângulo por igual).
        var state = random_seed(RANDOM_STREAM_USER + 13u + c, index, 0u);
        let turn = fract(vec2f(random_unit(random_next(&state)), random_unit(random_next(&state)))
            + f32(time.frame & 1023u) * vec2f(0.7548776662, 0.5698402910));
        // Na fonte larga, `AS_RAYS` raios, um por célula de uma grade 2 × 2 da fonte (o mesmo deslocamento em todas); na
        // estreita, um à fonte inteira. Cada um a um ponto dela pela forma (`light_source_point`, spec 042: o retângulo, o disco, a esfera).
        var blocked = 0.0;
        var lit = 0.0;
        let wide = light_source_solid_angle(light, origin) >= AS_WIDE;
        for (var r = 0u; r < AS_RAYS; r++) {
            if (!wide && r > 0u) { break; }
            let aim = light_source_point(light, origin,
                select(turn, (vec2f(f32(r & 1u), f32(r >> 1u)) + turn) * 0.5, wide));
            // O ponto da fonte abaixo do horizonte da superfície não a ilumina (a integral da luz já o exclui): não
            // entra na fração — nem como visto nem como tapado.
            if (aim.dist <= 0.0 || dot(n, aim.l) <= 0.0) { continue; }
            lit += 1.0;
            if (ray_scene_occluded(origin, aim.l, aim.dist * 0.999)) { blocked += 1.0; }
        }
        // A fração tapada entre os pontos que iluminam a superfície (nenhum: nada a tapar).
        visible[c >> 2u][c & 3u] = 1.0 - blocked / max(lit, 1.0);
    }
    textureStore(as_traced_out, q, visible[0]);
    if (asp.count > 4u) { textureStore(as_traced_b_out, q, visible[1]); }
    textureStore(as_point_out, q, vec4f(p, 1.0));
}
