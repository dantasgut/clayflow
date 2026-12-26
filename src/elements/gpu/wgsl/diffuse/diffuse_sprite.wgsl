// Desenho das partículas secundárias de um fluido (spec 010, `DiffuseMaterial`): um quad virado para a câmera por
// vértice da nuvem de pontos (posição; uv = tipo e fração de vida), com a aparência do tipo — spray: gotícula
// (esfera com reflexo especular e Fresnel, tom de água); espuma: disco branco que se dissolve com a vida (descarte
// pontilhado, sem mistura); bolha: anel claro. Morta: fora do recorte. Direção da luz pelo ponto de cena
// `scene_lighting` (spec 011): cada tipo com o seu fechamento sobre a normal do impostor, o mesmo modelo do forward. Com
// o antisserrilhado temporal (spec 034), o passe de movimento desenha o mesmo quadrado com `fs_motion`, pelos vértices do
// quadro anterior (`point_previous_vertices`: a nuvem que a GPU reescreve guarda a do quadro anterior).

struct DiffuseOut {
    // Invariante: o passe de cor e o de movimento (teste igual) chegam à mesma profundidade bit a bit.
    @builtin(position) @invariant clip_position: vec4f,
    @location(0) corner: vec2f,
    @location(1) @interpolate(flat) material_slot: u32,
    @location(2) @interpolate(flat) kind: f32,
    @location(3) @interpolate(flat) life: f32,
    @location(4) @interpolate(flat) id: u32,
    @location(5) center: vec3f,
    // O centro em clip no quadro anterior e neste, sem o deslocamento da amostra (spec 034).
    @location(6) motion_previous: vec4f,
    @location(7) motion_current: vec4f,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32, @builtin(instance_index) instance: u32) -> DiffuseOut {
    var out: DiffuseOut;
    var corners = array<vec2f, 6>(
        vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
        vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0),
    );
    let corner = corners[index % 6u];
    let point = index / 6u;
    let m = point_vertices[point];
    let r = renderables[draw_visible[instance]];
    let material = materials[r.materialSlot];
    let camera = cameras[active_camera.slot];
    let local = vec3f(m.px, m.py, m.pz);
    out.corner = corner;
    out.material_slot = r.materialSlot;
    out.kind = m.u;
    out.life = m.v;
    out.id = point;
    if (!all(abs(local) < vec3f(1e8))) {
        out.clip_position = vec4f(2.0, 2.0, 2.0, 1.0);
        return out;
    }
    let radius = material.radii[u32(clamp(out.kind, 0.0, 2.0))];
    let w = worlds[r.transformSlot];
    let world = world_relative(w.world, w.block, camera.block, camera.origin.xyz) * vec4f(local, 1.0);
    out.center = world.xyz;
    let view = camera.view * world;
    out.clip_position = camera.projection * vec4f(view.xy + corner * radius, view.z, 1.0);
    // Vetores de movimento (spec 034): o vértice no quadro anterior (o da geometria que a GPU reescreve; nas outras, o
    // mesmo) pela matriz anterior; o ponto do quadrado acompanha o centro.
    let p = point_previous_vertices[point];
    // O ponto que nasceu neste quadro (o anterior fora do recorte, morto) fica sem movimento: a distância o recomeça.
    let before = select(local, vec3f(p.px, p.py, p.pz), all(abs(vec3f(p.px, p.py, p.pz)) < vec3f(1e8)));
    let pw = previous_worlds[r.transformSlot];
    let previous = world_relative(pw.world, pw.block, camera.block, camera.origin.xyz) * vec4f(before, 1.0);
    let offset = vec4f(corner * radius, 0.0, 0.0);
    out.motion_current = camera.unjitteredViewProjection * world + camera.projection * offset;
    out.motion_previous = camera.previousViewProjection * previous + camera.projection * offset;
    return out;
}

// Passe de movimento (spec 034): o deslocamento do ponto do pixel na tela desde o quadro anterior, em uv (anterior −
// atual), o mesmo da superfície e do que está atrás (rg e ba), com a profundidade do passe principal (teste igual).
@fragment
fn fs_motion(in: DiffuseOut) -> @location(0) vec4f {
    if (dot(in.corner, in.corner) > 1.0) { discard; }
    return motion_from_clips(in.motion_previous, in.motion_current);
}


// Hash do pixel e da partícula → [0, 1) (descarte pontilhado da espuma).
fn diffuse_dither(p: vec2f, id: u32) -> f32 {
    return random_unit(pcg_hash(hash_cell(vec3u(u32(p.x), u32(p.y), id))));
}

/**
 * O fragmento do quadrado é do desenho do tipo? O disco; na espuma, o pontilhado que some com a vida e é mais ralo na
 * borda; na bolha, o anel (o centro vazado). O mesmo recorte na profundidade e na cor.
 */
fn diffuse_covered(in: DiffuseOut) -> bool {
    let r2 = dot(in.corner, in.corner);
    if (r2 > 1.0) { return false; }
    if (in.kind < 0.5) { return true; }
    if (in.kind < 1.5) { return diffuse_dither(in.clip_position.xy, in.id) <= in.life * (1.0 - r2 * 0.6); }
    return r2 >= 0.55;
}

// Passe de profundidade (spec 033): o recorte do tipo, sem sombrear — depois dele a cor sombreia só o fragmento
// visível de cada pixel (teste igual), não cada partícula empilhada na queda.
@fragment
fn fs_depth(in: DiffuseOut) {
    if (!diffuse_covered(in)) { discard; }
}

@fragment
fn fs_main(in: DiffuseOut) -> @location(0) vec4f {
    if (!diffuse_covered(in)) { discard; }
    let r2 = dot(in.corner, in.corner);
    let material = materials[in.material_slot];
    let camera = cameras[active_camera.slot];
    let n_view = vec3f(in.corner, sqrt(1.0 - r2));
    let n = normalize(mat3x3f(camera.inverseView[0].xyz, camera.inverseView[1].xyz, camera.inverseView[2].xyz) * n_view);
    let radius = material.radii[u32(clamp(in.kind, 0.0, 2.0))];
    let p = in.center + n * radius;
    let v = normalize(camera.position.xyz - p);
    let fog = scene_fog(p);
    if (in.kind < 0.5) {
        // Spray: gotícula — água (dielétrico liso de IOR 1,33) sobre o tom do spray.
        let c = closure_add(
            closure_diffuse(material.spray_color.rgb, 0.0),
            closure_dielectric(1.33, vec3f(1.0), 0.05, 0.0, vec3f(0.0)),
        );
        return vec4f(scene_lighting(c, p, n, v) * fog.transmittance + fog.scattered, 1.0);
    }
    if (in.kind < 1.5) {
        // Espuma: difusa e translúcida (o pontilhado dela em `diffuse_covered`).
        let c = closure_add(closure_diffuse(material.foam_color.rgb, 1.0), closure_scale(closure_translucent(material.foam_color.rgb), 0.4));
        return vec4f(scene_lighting(c, p, n, v) * fog.transmittance + fog.scattered, 1.0);
    }
    // Bolha: o anel que reflete como água.
    let c = closure_add(
        closure_scale(closure_diffuse(material.bubble_color.rgb, 0.0), 0.3),
        closure_dielectric(1.33, vec3f(1.0), 0.05, 0.0, vec3f(0.0)),
    );
    return vec4f(scene_lighting(c, p, n, v) * fog.transmittance + fog.scattered, 1.0);
}
