// A composição das partículas secundárias de um fluido (spec 050) sobre a cor da cena: em cada pixel, a espessura
// óptica somada pelas manchas (`diffuse_sprite.wgsl`) vira cobertura — 1 − exp(−τ) — e a cor média delas é iluminada
// UMA vez pela luz da cena, como um meio branco que espalha a luz: onde é denso, uma superfície difusa (a normal é a da
// frente do aglomerado, pela distância média dos vizinhos); onde é ralo, metade da luz vem de trás (a névoa de gotas).
// A normal vem da distância média das manchas; o ponto iluminado fica na frente da mancha mais próxima do pixel. O custo é fixo por pixel coberto, com qualquer
// número de partículas. Misturada pelo pipeline: cor · cobertura + cena · (1 − cobertura).
// Requer: fullscreen (VsOut), view_space, closure, scene_lighting, scene_fog, cameras, active_camera; dc_accum,
// dc_moment.

// A menor espessura somada que se compõe (abaixo dela a cobertura não passa de um nível do alvo de 8 bits).
const DC_MIN_TAU: f32 = 0.002;
// O passo (pixels) das diferenças da distância que dão a normal.
const DC_NORMAL_STEP: i32 = 2;

// A espessura somada e a distância média (m) das manchas no pixel.
fn dc_sample(pixel: vec2i) -> vec2f {
    let last = vec2i(textureDimensions(dc_accum)) - vec2i(1);
    let q = clamp(pixel, vec2i(0), last);
    let tau = textureLoad(dc_accum, q, 0).a;
    let moment = textureLoad(dc_moment, q, 0).r;
    return vec2f(tau, moment / max(tau * DIFFUSE_DISTANCE_SCALE, 1e-12));
}

// O ponto da vista do pixel `pixel` à distância `ahead` à frente da câmera.
fn dc_view_point(pixel: vec2f, size: vec2f, ahead: f32, projection: mat4x4f) -> vec3f {
    let ndc = pixel_to_ndc(pixel, size);
    if (is_orthographic(projection)) {
        return vec3f(
            (ndc.x - projection[3][0]) / projection[0][0],
            (ndc.y - projection[3][1]) / projection[1][1],
            -ahead,
        );
    }
    return vec3f(
        ahead * (ndc.x + projection[2][0]) / projection[0][0],
        ahead * (ndc.y + projection[2][1]) / projection[1][1],
        -ahead,
    );
}

// A diferença do ponto ao longo de um eixo da tela: pelos dois vizinhos, por um só, ou nenhuma.
fn dc_slope(before: vec3f, before_tau: f32, after: vec3f, after_tau: f32, here: vec3f) -> vec3f {
    let b = before_tau > DC_MIN_TAU;
    let a = after_tau > DC_MIN_TAU;
    if (a && b) { return after - before; }
    if (a) { return after - here; }
    if (b) { return here - before; }
    return vec3f(0.0);
}

@fragment
fn diffuse_composite_fs(in: VsOut) -> @location(0) vec4f {
    let pixel = vec2i(in.clip_position.xy);
    let accum = textureLoad(dc_accum, pixel, 0);
    let tau = accum.a;
    // Sem mancha no pixel (ou a soma sem valor): a cena fica.
    if (!(tau > DC_MIN_TAU) || !(tau < 1e30)) { discard; }
    let here = dc_sample(pixel);
    let cover = 1.0 - exp(-tau);
    let color = clamp(accum.rgb / tau, vec3f(0.0), vec3f(1.0));
    let camera = cameras[active_camera.slot];
    let size = vec2f(textureDimensions(dc_accum));
    let center = in.clip_position.xy;
    let p_view = dc_view_point(center, size, here.y, camera.projection);
    // O ponto iluminado: na frente do aglomerado (a mancha mais próxima), não no meio dele — lá dentro as próprias
    // manchas fariam sombra nele. Sem miolo de mancha no pixel, a distância média.
    let nearness = textureLoad(dc_moment, pixel, 0).a;
    let front = select(here.y, min(1.0 / max(nearness, 1e-6), here.y), nearness > 0.0);
    let lit_view = dc_view_point(center, size, front, camera.projection);
    // A normal da frente do aglomerado: o plano da distância média nos vizinhos.
    let reach = DC_NORMAL_STEP;
    let l = dc_sample(pixel - vec2i(reach, 0));
    let r = dc_sample(pixel + vec2i(reach, 0));
    let u = dc_sample(pixel - vec2i(0, reach));
    let d = dc_sample(pixel + vec2i(0, reach));
    let s = f32(reach);
    let dx = dc_slope(
        dc_view_point(center - vec2f(s, 0.0), size, l.y, camera.projection), l.x,
        dc_view_point(center + vec2f(s, 0.0), size, r.y, camera.projection), r.x,
        p_view,
    );
    let dy = dc_slope(
        dc_view_point(center - vec2f(0.0, s), size, u.y, camera.projection), u.x,
        dc_view_point(center + vec2f(0.0, s), size, d.y, camera.projection), d.x,
        p_view,
    );
    let to_view = mat3x3f(camera.inverseView[0].xyz, camera.inverseView[1].xyz, camera.inverseView[2].xyz);
    let p = (camera.inverseView * vec4f(lit_view, 1.0)).xyz;
    let v_view = select(normalize(-p_view), vec3f(0.0, 0.0, 1.0), is_orthographic(camera.projection));
    var n_view = cross(dx, dy);
    let len = length(n_view);
    n_view = select(v_view, n_view / max(len, 1e-20), len > 1e-12);
    if (dot(n_view, v_view) < 0.0) { n_view = -n_view; }
    // Onde é ralo a distância média salta de uma mancha para outra: a normal fica a da vista.
    n_view = normalize(mix(v_view, n_view, cover));
    let n = normalize(to_view * n_view);
    let v = normalize(to_view * v_view);
    let c = closure_add(
        closure_scale(closure_diffuse(color, 0.0), mix(0.5, 1.0, cover)),
        closure_scale(closure_translucent(color), mix(0.5, 0.0, cover)),
    );
    let fog = scene_fog(p);
    let lit = scene_lighting(c, p, n, v) * fog.transmittance + fog.scattered;
    // O que não tem valor (uma luz sem valor no ponto) não entra na cena.
    let safe = select(vec3f(0.0), clamp(lit, vec3f(0.0), vec3f(65504.0)), lit == lit);
    return vec4f(safe, cover);
}
