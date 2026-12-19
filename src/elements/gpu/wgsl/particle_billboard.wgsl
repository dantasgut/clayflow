// Cartões de partículas (spec 047, T037): um retângulo voltado à câmera por partícula, com a posição lida do pool do
// corpo pela partícula da instância na lista do descarte (`particle_list`), como o sprite (`particle_sprite.wgsl`). O
// cartão é uma superfície plana de frente para quem vê: o fechamento vem do ponto `material_eval` — o das constantes
// (a cor do material vezes a da partícula) ou a função `material` da entidade (um grafo: uma imagem, um padrão) — com
// o uv do cartão (0 a 1, a origem em cima à esquerda), e é iluminado pelo ponto de cena `scene_lighting`. O pixel com
// a opacidade abaixo do corte do material não é desenhado (o recorte da imagem); a mistura é do material transparente.
// A meia-altura é o atributo `size` da partícula — ou o `radius` do material — e a largura, ela vezes `aspect`; o
// atributo `rotation` gira o cartão em torno do eixo da vista. Com o antisserrilhado temporal, `fs_motion` grava o
// deslocamento do cartão (a partícula andou `vel · dt`) com o teste de profundidade igual: só onde o cartão ficou.
// Requer: structs CameraMatrices, ParticleBillboardMaterial, ParticleDrawParams, StandardMaterial; material_point_types;
// closure; closure_eval; material_eval; scene_lighting; scene_fog; o módulo do desenho do layout dos atributos.

struct CardOut {
    // Invariante: o passe de cor e o de movimento (teste igual) chegam à mesma profundidade bit a bit.
    @builtin(position) @invariant clip_position: vec4f,
    @location(0) uv: vec2f,
    // O ponto do cartão no referencial do quadro e na folha dele (metros a partir do centro).
    @location(1) position: vec3f,
    @location(2) sheet: vec2f,
    @location(3) motion_previous: vec4f,
    @location(4) motion_current: vec4f,
    // A cor (a da partícula vezes a do material).
    @location(5) @interpolate(flat) color: vec4f,
    // As tangentes do uv no referencial do quadro (metros por unidade de uv).
    @location(6) @interpolate(flat) dpdu: vec3f,
    @location(7) @interpolate(flat) dpdv: vec3f,
}

// Cantos do retângulo (dois triângulos).
fn card_corner(v: u32) -> vec2f {
    var corners = array<vec2f, 6>(
        vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
        vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0),
    );
    return corners[v % 6u];
}

@vertex
fn vs_main(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> CardOut {
    var out: CardOut;
    let slot = particle_draw.first + particle_list[instance];
    let material = materials[particle_draw.materialSlot];
    let camera = cameras[active_camera.slot];
    // A partícula em duas partes (spec 044): no referencial da câmera pela diferença exata.
    var block = vec3i(0);
    if (particle_draw.blockOffsetVec4 != NONE) {
        block = bitcast<vec4i>(particles[slot * particle_draw.strideVec4 + particle_draw.blockOffsetVec4]).xyz;
    }
    let center = relative_point(block, particles[slot * particle_draw.strideVec4 + particle_draw.posOffsetVec4].xyz,
        camera.block.xyz, camera.origin.xyz);
    let corner = card_corner(vertex);
    var tint = vec4f(1.0);
    if (particle_draw.colorOffsetVec4 != NONE) {
        tint = particles[slot * particle_draw.strideVec4 + particle_draw.colorOffsetVec4];
    }
    out.color = material.color * particle_look_color(slot, tint);
    // A folha: a meia-altura da partícula e a largura pela razão do material, girada em torno do eixo da vista.
    let half = vec2f(material.aspect, 1.0) * particle_look_radius(slot, material.radius);
    let angle = particle_look_rotation(slot);
    let axis_x = vec2f(cos(angle), sin(angle));
    let axis_y = vec2f(-axis_x.y, axis_x.x);
    let sheet = corner * half;
    let offset = axis_x * sheet.x + axis_y * sheet.y;
    out.uv = vec2f(corner.x, -corner.y) * 0.5 + 0.5;
    out.sheet = sheet;
    // Os eixos da vista no referencial do quadro: o cartão fica no plano da imagem que passa pelo centro.
    let right = camera.inverseView[0].xyz;
    let up = camera.inverseView[1].xyz;
    out.position = center + right * offset.x + up * offset.y;
    out.dpdu = (right * axis_x.x + up * axis_x.y) * (2.0 * half.x);
    out.dpdv = -(right * axis_y.x + up * axis_y.y) * (2.0 * half.y);
    // Posição não finita (explosão numérica): o retângulo sai do volume de recorte e não é desenhado.
    if (!all(abs(center) < vec3f(1e30))) {
        out.clip_position = vec4f(2.0, 2.0, 2.0, 1.0);
        return out;
    }
    let view = camera.view * vec4f(center, 1.0);
    out.clip_position = camera.projection * vec4f(view.xy + offset, view.z, 1.0);
    // O ponto do cartão acompanha o centro (o cartão só gira com a câmera, o que a matriz anterior já conta).
    var velocity = vec3f(0.0);
    if (particle_draw.velOffsetVec4 != NONE) {
        velocity = particles[slot * particle_draw.strideVec4 + particle_draw.velOffsetVec4].xyz;
    }
    // O tempo simulado que o quadro avançou: os passos da física dados nele (o relógio da cena, spec 042).
    let previous = center - velocity * (f32(time.steps) * time.stepDt);
    let shift = vec4f(offset, 0.0, 0.0);
    out.motion_current = camera.unjitteredViewProjection * vec4f(center, 1.0) + camera.projection * shift;
    out.motion_previous = camera.previousViewProjection * vec4f(previous, 1.0) + camera.projection * shift;
    return out;
}

// Passe de movimento (spec 034): o deslocamento do ponto do pixel na tela desde o quadro anterior. O teste de
// profundidade igual deixa passar só os pixels que o passe de cor desenhou (os recortados pela opacidade não têm a
// profundidade do cartão).
@fragment
fn fs_motion(in: CardOut) -> @location(0) vec4f {
    return motion_from_clips(in.motion_previous, in.motion_current);
}

// A cor do pixel do cartão sob a luz da cena (com a névoa) e a opacidade dele. Lê derivadas de tela: chamada em fluxo
// uniforme, no começo do fragmento.
fn card_shade(in: CardOut) -> vec4f {
    let camera = cameras[active_camera.slot];
    let material = materials[particle_draw.materialSlot];
    // A normal do cartão: de frente para a câmera (o eixo da vista no referencial do quadro).
    let n = normalize(camera.inverseView[2].xyz);
    // A largura do pixel no ponto e as derivadas do uv em fluxo uniforme, antes do recorte.
    let footprint = max(length(dpdx(in.position)), length(dpdy(in.position)));
    let duvdx = dpdx(in.uv);
    let duvdy = dpdy(in.uv);
    let extent = vec2f(length(in.dpdu), length(in.dpdv));
    let sample = SurfaceSample(
        in.position + camera_absolute_offset(active_camera.slot),
        n,
        in.uv,
        time.simulated,
        // Um plano: a métrica da folha em metros, sem curvatura.
        vec3f(1.0, 0.0, 1.0),
        vec4f(0.0),
        vec3f(0.0),
        footprint,
        duvdx,
        duvdy,
        in.dpdu,
        in.dpdv,
        // A posição no objeto é a da folha do cartão (o centro na origem): os padrões maciços acompanham a partícula.
        vec3f(in.sheet, 0.0),
        vec3f(extent.x, 0.0, 0.0),
        vec3f(0.0, -extent.y, 0.0),
        in.position,
        WorldPoint(camera.block.xyz, camera.origin.xyz + in.position),
        vec4f(0.0),
        vec4f(0.0),
    );
    let c = material_eval(sample, StandardMaterial(in.color, material.roughness, 0.0, 0.0, 0.0), particle_draw.fnSlot);
    if (c.opacity < material.cutoff) { discard; }
    let v = normalize(camera.position.xyz - in.position);
    let fog = scene_fog(in.position);
    let lit = scene_lighting(c, in.position, n, v) + closure_emitted(c, n, v);
    return vec4f(min(lit * fog.transmittance + fog.scattered, vec3f(65504.0)), c.opacity);
}

@fragment
fn fs_main(in: CardOut) -> @location(0) vec4f {
    return card_shade(in);
}

// A mistura ponderada independente de ordem (spec 047, T038; McGuire e Bavoil 2013) dos corpos transparentes além do
// orçamento da ordenação: cada pixel de cartão soma a cor pré-multiplicada e a opacidade com um peso que cai com a
// distância à câmera (o que está perto pesa mais na média) no alvo de acúmulo, e multiplica o que passa (1 − opacidade)
// no de transmitância; a composição divide um pelo outro (`particle_weighted_composite.wgsl`). O peso vai de 10 (até
// ~5 m) a 0,01 (além de ~160 m): cabe no meio-float do acúmulo com a cor em HDR.
struct CardWeighted {
    @location(0) accum: vec4f,
    @location(1) reveal: f32,
}

@fragment
fn fs_weighted(in: CardOut) -> CardWeighted {
    let shaded = card_shade(in);
    let camera = cameras[active_camera.slot];
    // A distância à frente da câmera (a vista olha para −z).
    let z = max(dot(camera.position.xyz - in.position, camera.inverseView[2].xyz), 0.0);
    let far = z / 200.0;
    let near = z / 5.0;
    let weight = shaded.a * clamp(10.0 / (1e-5 + near * near + far * far * far * far * far * far), 1e-2, 10.0);
    return CardWeighted(vec4f(shaded.rgb * shaded.a, shaded.a) * weight, shaded.a);
}
