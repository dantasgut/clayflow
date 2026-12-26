// Desenho das partículas secundárias de um fluido (spec 010, `DiffuseMaterial`) por acúmulo (Ihmsen et al. 2012, a
// densidade somada ao longo do raio): cada partícula vale por um punhado de bolhas ou de gotas — o volume de água com ar
// de onde ela nasceu — e desenha uma mancha suave virada para a câmera (um quad por vértice da nuvem de pontos: posição;
// uv = tipo e fração de vida), que soma espessura óptica nos alvos do estágio (mistura aditiva; teste de profundidade
// contra a cena, sem gravar). O perfil da mancha cai a zero na borda: (1 − r²)². Uma partícula sozinha tem pouca
// espessura (quase não se vê); onde dezenas se sobrepõem a soma fecha o branco. A cor e a luz são da composição
// (`diffuse_composite.wgsl`), uma vez por pixel — aqui nenhuma partícula é sombreada.
//
// O raio da mancha é o do tipo (`radii`), com piso em pixels (`radii.w`): longe, a mancha não fica menor que o piso e a
// espessura cai com a área (a mesma quantidade de bolhas espalhada na mancha maior). Perto demais da câmera a mancha
// para em `DIFFUSE_MAX_PIXELS` e se desfaz (a câmera dentro da espuma não empilha quadros de tela cheia). A mancha é
// testada pela frente dela (o centro menos o raio): a espuma pousada numa superfície aparece inteira.
// Saídas: o acúmulo (cor · τ, τ, somados) e o momento da distância — r: distância · τ · `DIFFUSE_DISTANCE_SCALE`,
// somada (a distância média); a: o inverso da distância da frente da mancha mais próxima (o máximo: a frente do
// aglomerado, onde a composição põe o ponto iluminado — fora dele, não no meio, onde ele faria sombra em si mesmo).

// O maior raio desenhado, em pixels.
const DIFFUSE_MAX_PIXELS: f32 = 96.0;
// O perfil da mancha a partir do qual ela conta para a frente do aglomerado (o miolo: metade do raio).
const DIFFUSE_FRONT_PROFILE: f32 = 0.5;

struct DiffuseOut {
    @builtin(position) clip_position: vec4f,
    @location(0) corner: vec2f,
    // A espessura óptica no centro da mancha.
    @location(1) @interpolate(flat) tau: f32,
    @location(2) @interpolate(flat) color: vec3f,
    // A distância do centro à frente da câmera (m), na escala do alvo.
    @location(3) @interpolate(flat) distance: f32,
    // O inverso da distância (1/m) da frente da mancha.
    @location(4) @interpolate(flat) nearness: f32,
}

struct DiffuseAccum {
    @location(0) accum: vec4f,
    @location(1) moment: vec4f,
}

@vertex
fn vs_accum(@builtin(vertex_index) index: u32) -> DiffuseOut {
    var out: DiffuseOut;
    var corners = array<vec2f, 6>(
        vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
        vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0),
    );
    let corner = corners[index % 6u];
    let m = point_vertices[index / 6u];
    let material = materials[diffuse_draw.materialSlot];
    let camera = cameras[active_camera.slot];
    let local = vec3f(m.px, m.py, m.pz);
    out.corner = corner;
    out.clip_position = vec4f(2.0, 2.0, 2.0, 1.0);
    // O ponto estacionado longe (morto) e o que o estágio ainda não gravou (o buffer nasce zerado, sem a normal: todos
    // no mesmo lugar, um por cima do outro) ficam fora do recorte.
    if (!all(abs(local) < vec3f(1e8)) || m.ny == 0.0) { return out; }
    let w = worlds[diffuse_draw.transformSlot];
    let world = world_relative(w.world, w.block, camera.block, camera.origin.xyz) * vec4f(local, 1.0);
    let view = camera.view * world;
    let orthographic = is_orthographic(camera.projection);
    let ahead = -view.z;
    if (!orthographic && !(ahead > 0.0)) { return out; }
    // O lado de um pixel (m) na distância da partícula (na projeção ortográfica, o mesmo em toda parte).
    let pixel = 2.0 * select(ahead, 1.0, orthographic)
        / (max(diffuse_draw.viewport.y, 1.0) * camera.projection[1][1]);
    let kind = u32(clamp(m.u, 0.0, 2.0));
    let physical = material.radii[kind];
    if (!(physical > 0.0)) { return out; }
    let lower = material.radii.w * pixel;
    let upper = max(DIFFUSE_MAX_PIXELS * pixel, lower);
    let radius = clamp(physical, lower, upper);
    // A mesma quantidade de bolhas na mancha maior (o piso); a mancha cortada pelo teto se desfaz.
    let spread = min(physical / radius, 1.0);
    let near = min(upper / physical, 1.0);
    var tau = material.thickness[kind] * spread * spread * near;
    // A espuma se dissolve com a vida.
    if (kind == 1u) { tau *= clamp(m.v, 0.0, 1.0); }
    if (!(tau > 0.0)) { return out; }
    out.tau = tau;
    out.color = select(
        select(material.bubble_color.rgb, material.foam_color.rgb, kind == 1u),
        material.spray_color.rgb,
        kind == 0u,
    );
    out.distance = min(ahead, DIFFUSE_DISTANCE_MAX) * DIFFUSE_DISTANCE_SCALE;
    let at = camera.projection * vec4f(view.xy + corner * radius, view.z, 1.0);
    // A profundidade é a da frente da mancha (o centro menos o raio, sem passar da metade da distância à câmera); a
    // posição na tela é a do centro.
    let front_z = view.z + select(min(radius, 0.5 * ahead), radius, orthographic);
    out.nearness = 1.0 / max(-front_z, 1e-3);
    let front = camera.projection * vec4f(view.xy, front_z, 1.0);
    out.clip_position = vec4f(at.xy, front.z / front.w * at.w, at.w);
    return out;
}

@fragment
fn fs_accum(in: DiffuseOut) -> DiffuseAccum {
    let r2 = dot(in.corner, in.corner);
    if (r2 >= 1.0) { discard; }
    let profile = (1.0 - r2) * (1.0 - r2);
    let tau = in.tau * profile;
    // A frente conta no miolo da mancha (a borda rala de uma mancha solta à frente não é a frente do aglomerado).
    let nearness = select(0.0, in.nearness, profile > DIFFUSE_FRONT_PROFILE);
    return DiffuseAccum(vec4f(in.color * tau, tau), vec4f(in.distance * tau, 0.0, 0.0, nearness));
}
