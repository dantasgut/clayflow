// Sprites de partículas (spec 008): um quad virado para a câmera por partícula, com a posição lida direto do pool do
// corpo (`array<vec4f>`, stride e deslocamento do campo `pos` em `ParticleDrawParams`) pela partícula da instância na
// lista do descarte (`particle_list`, spec 034 T060d) — sem cópia para vertex buffer. Desenhado como esfera impostora (normal reconstruída no fragmento) iluminada pelo mesmo
// modelo do forward (ponto `scene_lighting`, spec 011: o fechamento da cor do material sobre a normal do impostor). Structs `CameraMatrices`, `PointSpriteMaterial`, `ParticleFrameParams`
// e `ParticleDrawParams` gerados dos schemas; recursos declarados pelo módulo (spec 031): o pool do corpo (o do
// pipeline), o dos materiais de sprite e a região do corpo desenhado (offset dinâmico). Com o antisserrilhado temporal
// (spec 034), o passe de movimento desenha o mesmo quadrado com `fs_motion`: a partícula andou `vel · dt` no quadro.
// A cor e o raio são da partícula (spec 047, T035; `particle_look_*`, o módulo do layout dos atributos do corpo): a cor
// do atributo `color` — ou a do registro dela, ou 1 — multiplica a do material; o atributo `size`, se positivo, é o
// raio no lugar do do material. A esfera impostora não muda com o giro em torno do eixo da vista (o atributo
// `rotation` é dos materiais de cartão e de malha).

struct SpriteOut {
    // Invariante: o passe de cor e o de movimento (teste igual) chegam à mesma profundidade bit a bit.
    @builtin(position) @invariant clip_position: vec4f,
    @location(0) corner: vec2f,
    @location(1) center: vec3f,
    // Vetores de movimento (spec 034): o centro em clip no quadro anterior e neste, sem o deslocamento da amostra.
    @location(2) motion_previous: vec4f,
    @location(3) motion_current: vec4f,
    // A cor (a da partícula vezes a do material) e o raio da partícula.
    @location(4) @interpolate(flat) color: vec4f,
    @location(5) @interpolate(flat) radius: f32,
    // A luz que a partícula emite (spec 047, T070).
    @location(6) @interpolate(flat) emitted: vec3f,
}

// Cantos do quad (dois triângulos).
fn sprite_corner(v: u32) -> vec2f {
    var corners = array<vec2f, 6>(
        vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
        vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0),
    );
    return corners[v % 6u];
}

@vertex
fn vs_main(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> SpriteOut {
    var out: SpriteOut;
    // A partícula da instância: a lista do descarte pela GPU (spec 034, T060d; as visíveis, na ordem do corpo).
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
    let corner = sprite_corner(vertex);
    out.corner = corner;
    out.center = center;
    var tint = vec4f(1.0);
    if (particle_draw.colorOffsetVec4 != NONE) {
        tint = particles[slot * particle_draw.strideVec4 + particle_draw.colorOffsetVec4];
    }
    out.color = material.color * particle_look_color(slot, tint);
    let radius = particle_look_radius(slot, material.radius);
    out.radius = radius;
    out.emitted = particle_emitted(slot, out.color.rgb, vec2f(material.emission, material.emissionFrom));
    // Posição não finita (explosão numérica): o quad sai do volume de recorte e não é desenhado.
    if (!all(abs(center) < vec3f(1e30))) {
        out.clip_position = vec4f(2.0, 2.0, 2.0, 1.0);
        return out;
    }
    let view = camera.view * vec4f(center, 1.0);
    out.clip_position = camera.projection * vec4f(view.xy + corner * radius, view.z, 1.0);
    // O ponto do quadrado acompanha o centro (o quadrado só gira com a câmera, o que a matriz anterior já conta).
    var velocity = vec3f(0.0);
    if (particle_draw.velOffsetVec4 != NONE) {
        velocity = particles[slot * particle_draw.strideVec4 + particle_draw.velOffsetVec4].xyz;
    }
    // O tempo simulado que o quadro avançou: os passos da física dados nele (o relógio da cena, spec 042).
    let previous = center - velocity * (f32(time.steps) * time.stepDt);
    let offset = vec4f(corner * radius, 0.0, 0.0);
    out.motion_current = camera.unjitteredViewProjection * vec4f(center, 1.0)
        + camera.projection * offset;
    out.motion_previous = camera.previousViewProjection * vec4f(previous, 1.0)
        + camera.projection * offset;
    return out;
}

// Passe de movimento (spec 034): o deslocamento do ponto do pixel na tela desde o quadro anterior, em uv (anterior −
// atual), o mesmo da superfície e do que está atrás (rg e ba), com a profundidade do passe principal (teste igual).
@fragment
fn fs_motion(in: SpriteOut) -> @location(0) vec4f {
    if (dot(in.corner, in.corner) > 1.0) { discard; }
    return motion_from_clips(in.motion_previous, in.motion_current);
}

@fragment
fn fs_main(in: SpriteOut) -> @location(0) vec4f {
    let r2 = dot(in.corner, in.corner);
    if (r2 > 1.0) { discard; }
    let camera = cameras[active_camera.slot];
    // Normal da esfera impostora (espaço da câmera → mundo) e o ponto na superfície dela.
    let n_view = vec3f(in.corner, sqrt(1.0 - r2));
    let n = normalize(mat3x3f(camera.inverseView[0].xyz, camera.inverseView[1].xyz, camera.inverseView[2].xyz) * n_view);
    let p = in.center + n * in.radius;
    let v = normalize(camera.position.xyz - p);
    let c = closure_from_params(SurfaceParams(in.color, 0.5, 0.0, in.emitted));
    let fog = scene_fog(p);
    // A luz da cena na esfera mais a que a própria partícula emite (spec 047, T070).
    let lit = scene_lighting(c, p, n, v) + closure_emitted(c, n, v);
    return vec4f(lit * fog.transmittance + fog.scattered, in.color.a);
}
