// Desenho forward. Structs `CameraMatrices`, `WorldTransform`, `Renderable`, `SurfaceDiff`,
// `StandardMaterial` e `ForwardFrameParams` gerados dos schemas; os recursos (câmeras, mundo, registros, instâncias,
// geometria diferencial, material, parâmetros do quadro) são declarados pelo módulo (spec 031). Projeção pelo ponto
// `camera_clip` (pronta: `viewProjection`; spec 009); o fechamento de espalhamento pelo ponto `material_eval` (pronto: o
// das constantes do material; spec 011). A luz chega pelo ponto de cena `scene_lighting` (spec 011): as luzes do pool,
// o hemisfério, a sombra e a água contribuem sem o desenho conhecê-los. Sombreamento físico em HDR: a cor sai linear,
// sem corte (a apresentação mapeia).

struct VsIn {
    @location(0) position: vec3<f32>,
    @location(1) normal:   vec3<f32>,
    @location(2) uv:       vec2<f32>,
    // A posição no quadro anterior (spec 034): a da geometria que a GPU reescreve; nas outras, a mesma.
    @location(3) previous_position: vec3<f32>,
}

struct VsOut {
    // Invariante: o passe de profundidade e o de cor (pipelines distintos) chegam à mesma profundidade bit a bit.
    @builtin(position) @invariant clip_position: vec4<f32>,
    @location(0) world_normal: vec3<f32>,
    @location(1) world_position: vec3<f32>,
    @location(2) @interpolate(flat) material_slot: u32,
    // uv da geometria e o slot da função `material` da entidade (spec 009).
    @location(3) uv: vec2<f32>,
    @location(4) @interpolate(flat) fn_slot: u32,
    // Geometria diferencial interpolada (spec 010): E, F, G; K, H, k1, k2; direção principal em mundo.
    @location(5) metric: vec3<f32>,
    @location(6) curvature: vec4<f32>,
    @location(7) principal: vec3<f32>,
    // Origem do objeto em mundo (spec 011: a corda dos transmissivos convexos simétricos em torno dela).
    @location(8) @interpolate(flat) origin: vec3<f32>,
    // Vetores de movimento (spec 034): o ponto em clip no quadro anterior e neste, sem o deslocamento da amostra.
    @location(9) motion_previous: vec4<f32>,
    @location(10) motion_current: vec4<f32>,
    // A posição no objeto (spec 011): a coordenada dos padrões maciços.
    @location(11) object_position: vec3<f32>,
    // Os atributos por vértice da geometria de um grafo (spec 049): oito números interpolados.
    @location(12) attributes0: vec4<f32>,
    @location(13) attributes1: vec4<f32>,
}

@vertex
fn vs_main(
    in: VsIn,
    @builtin(instance_index) instance: u32,
    @builtin(vertex_index) vertex: u32,
) -> VsOut {
    var out: VsOut;
    let r = renderables[draw_visible[instance]];
    let w = worlds[r.transformSlot];
    let cam = cameras[active_camera.slot];
    // A matriz no referencial da câmera, pela diferença exata de blocos (spec 044).
    let model = world_relative(w.world, w.block, cam.block, cam.origin.xyz);
    let world = model * vec4<f32>(in.position, 1.0);
    out.clip_position = camera_clip(active_camera.slot, world);
    out.world_position = world.xyz;
    out.object_position = in.position;
    out.world_normal = w.normal * in.normal;
    out.material_slot = r.materialSlot;
    out.uv = in.uv;
    out.fn_slot = r.fnSlot;
    out.origin = model[3].xyz;
    out.motion_current = cam.unjitteredViewProjection * world;
    // O quadro anterior levado ao referencial da câmera de agora; a vista-projeção anterior já está nele.
    let pw = previous_worlds[r.transformSlot];
    let previous_model = world_relative(pw.world, pw.block, cam.block, cam.origin.xyz);
    out.motion_previous = cam.previousViewProjection * (previous_model * vec4<f32>(in.previous_position, 1.0));
    if (r.diffSlot != NONE) {
        let d = surface_diff[r.diffSlot + vertex];
        out.metric = d.metric.xyz;
        out.curvature = d.curvature;
        let dir = mat3x3<f32>(w.world[0].xyz, w.world[1].xyz, w.world[2].xyz) * d.principal.xyz;
        out.principal = select(vec3<f32>(0.0), normalize(dir), d.principal.w > 0.0 && dot(dir, dir) > 0.0);
    }
    if (r.attributeSlot != NONE) {
        let a = vertex_attributes[r.attributeSlot + vertex];
        out.attributes0 = a.a;
        out.attributes1 = a.b;
    }
    // Os atributos desta instância (as cópias de um grafo, spec 049): os mesmos canais, o mesmo valor em todo o desenho.
    if (r.instanceAttributeSlot != NONE) {
        let a = vertex_attributes[r.instanceAttributeSlot];
        out.attributes0 = a.a;
        out.attributes1 = a.b;
    }
    return out;
}

// Fragmento do passe de profundidade (spec 033): nada a sombrear — só a profundidade do vértice é gravada.
@fragment
fn fs_depth() {}

// Passe de movimento (spec 034): o deslocamento do ponto do pixel na tela desde o quadro anterior, em uv (anterior −
// atual), sem o deslocamento da amostra. Opacos (rg e, repetido, ba): depois do passe principal, com a profundidade dele
// (teste igual). Transmissivos: depois da transmissão, só rg (a superfície); ba guarda o movimento do que está atrás —
// o que o transmissivo mostra.
@fragment
fn fs_motion(in: VsOut) -> @location(0) vec4<f32> {
    return motion_from_clips(in.motion_previous, in.motion_current);
}

// Direção para o observador no ponto `p`: da posição da câmera (perspectiva) ou o eixo da vista (ortográfica).
fn forward_view_dir(cam: CameraMatrices, p: vec3f) -> vec3f {
    return select(normalize(cam.position.xyz - p), normalize(cam.inverseView[2].xyz), is_orthographic(cam.projection));
}

// Saída do fragmento do forward: a cor e a luz que chega ao ponto (spec 034; o alvo `light` só existe sem MSAA — sem
// ele, a saída 1 é descartada).
struct ForwardOut {
    @location(0) color: vec4<f32>,
    @location(1) light: vec4<f32>,
}

// A superfície do fragmento: a normal geométrica voltada para quem vê e o fechamento do ponto `material`, com a água
// do ponto e o controle de serrilhado especular. Lê derivadas de tela: chamada em fluxo uniforme, no começo do fragmento.
struct ForwardSurface {
    n: vec3f,
    c: Closure,
}

fn forward_surface(in: VsOut, front: bool) -> ForwardSurface {
    let material = materials[in.material_slot];
    // A face de trás (só a do material de dois lados chega aqui; spec 034, T061a): a normal voltada para quem vê.
    let n = normalize(in.world_normal) * select(-1.0, 1.0, front);
    // Variância da normal na tela (controle de serrilhado especular) e a largura do pixel no ponto (filtragem na origem,
    // spec 034) em fluxo uniforme, antes de qualquer ramo.
    let variance = bsdf_normal_variance(n);
    let footprint = max(length(dpdx(in.world_position)), length(dpdy(in.world_position)));
    let duvdx = dpdx(in.uv);
    let duvdy = dpdy(in.uv);
    // Tangentes do uv em mundo (spec 011): a posição é linear no uv dentro do triângulo — dp/dx = P_u u_x + P_v v_x e
    // dp/dy = P_u u_y + P_v v_y resolvidos para P_u e P_v; uv degenerado (sem variação na tela): zero.
    let dpdx_world = dpdx(in.world_position);
    let dpdy_world = dpdy(in.world_position);
    let uv_det = duvdx.x * duvdy.y - duvdx.y * duvdy.x;
    let uv_inv = select(0.0, 1.0 / uv_det, abs(uv_det) > 1e-24);
    let dpdu = (dpdx_world * duvdy.y - dpdy_world * duvdx.y) * uv_inv;
    let dpdv = (dpdy_world * duvdx.x - dpdx_world * duvdy.x) * uv_inv;
    // As mesmas tangentes na posição do objeto (os padrões maciços).
    let dodx = dpdx(in.object_position);
    let dody = dpdy(in.object_position);
    let dodu = (dodx * duvdy.y - dody * duvdx.y) * uv_inv;
    let dodv = (dody * duvdx.x - dodx * duvdy.x) * uv_inv;
    // As derivadas do uv para os padrões são as da superfície lisa (a da normal interpolada), não as da faceta: numa
    // malha deslocada (spec 011) a faceta inclina com o relevo e, onde a malha mal resolve o detalhe, facetas vizinhas
    // teriam larguras de filtro diferentes — o padrão do material piscaria de triângulo em triângulo. O passo do pixel
    // sobre a faceta é levado ao plano tangente ao longo do raio de visão (s = Δp − v (Δp · n) / (v · n), com v · n
    // preso em 0,05) e resolvido nas tangentes do uv sem a componente normal. Sem relevo, a faceta já está no plano
    // tangente e nada muda.
    let to_eye = forward_view_dir(cameras[active_camera.slot], in.world_position);
    let facing = dot(to_eye, n);
    let facing_inv = select(-1.0, 1.0, facing >= 0.0) / max(abs(facing), 0.05);
    let step_x = dpdx_world - to_eye * (dot(dpdx_world, n) * facing_inv);
    let step_y = dpdy_world - to_eye * (dot(dpdy_world, n) * facing_inv);
    let tan_u = dpdu - n * dot(dpdu, n);
    let tan_v = dpdv - n * dot(dpdv, n);
    let m_e = dot(tan_u, tan_u);
    let m_f = dot(tan_u, tan_v);
    let m_g = dot(tan_v, tan_v);
    let m_det = m_e * m_g - m_f * m_f;
    let smooth_ok = m_det > 1e-24 * max(m_e * m_g, 1e-30);
    let m_inv = select(0.0, 1.0 / m_det, smooth_ok);
    let pattern_duvdx = select(duvdx, vec2f(
        m_g * dot(step_x, tan_u) - m_f * dot(step_x, tan_v),
        m_e * dot(step_x, tan_v) - m_f * dot(step_x, tan_u),
    ) * m_inv, smooth_ok);
    let pattern_duvdy = select(duvdy, vec2f(
        m_g * dot(step_y, tan_u) - m_f * dot(step_y, tan_v),
        m_e * dot(step_y, tan_v) - m_f * dot(step_y, tan_u),
    ) * m_inv, smooth_ok);
    // Fechamento pelo ponto `material` (spec 009/011; pronto: o das constantes do material).
    let sample = SurfaceSample(
        in.world_position + camera_absolute_offset(active_camera.slot),
        n,
        in.uv,
        time.simulated,
        in.metric,
        in.curvature,
        in.principal,
        footprint,
        pattern_duvdx,
        pattern_duvdy,
        dpdu,
        dpdv,
        in.object_position,
        dodu,
        dodv,
        in.world_position,
        WorldPoint(cameras[active_camera.slot].block.xyz, cameras[active_camera.slot].origin.xyz + in.world_position),
        in.attributes0,
        in.attributes1,
    );
    // A água no ponto, a película e a dos poros (ponto de cena `scene_wetness`, spec 034; seca, nada muda).
    let c = closure_specular_aa(
        closure_wet(material_eval(sample, material, in.fn_slot), scene_wetness(in.world_position, n, footprint)),
        variance,
    );
    return ForwardSurface(n, c);
}

@fragment
fn fs_main(in: VsOut, @builtin(front_facing) front: bool) -> ForwardOut {
    let surface = forward_surface(in, front);
    let n = surface.n;
    let c = surface.c;
    let v = forward_view_dir(cameras[active_camera.slot], in.world_position);
    // A soma das contribuições diretas tem o piso em zero: uma delas pode ter sinal (a correção de outra), e a luz que
    // chega a um ponto não é negativa.
    let direct = max(scene_direct_lighting(c, in.world_position, n, v), vec3f(0.0));
    let lit = direct + scene_indirect_lighting(c, in.world_position, n, v);
    let color = lit + closure_emitted(c, n, v);
    // A névoa entre a câmera e o ponto (ponto de cena `scene_fog`; sem névoa, nada muda).
    let fog = scene_fog(in.world_position);
    var out: ForwardOut;
    // O teto é o do formato do alvo da cena (meio-float, máx. 65504): a emissão e a luz chegam aqui sem corte.
    out.color = vec4<f32>(min(color * fog.transmittance + fog.scattered, vec3<f32>(65504.0)), c.opacity);
    // A luz que chega ao ponto (spec 034): o brilho refletido sobre o da refletância, a textura se cancela. A direta
    // separa na resolução temporal a sombra ou a luz que muda sobre a superfície parada (a rebatida fica fora: o ruído
    // dela, em manchas maiores que a vizinhança, pareceria luz mudando); a razão das totais reilumina o histórico.
    let albedo = max(ycocg(closure_albedo(c)).x, 1e-3);
    out.light = vec4<f32>(min(vec2<f32>(ycocg(direct).x, ycocg(lit).x) / albedo, vec2<f32>(60000.0)), 0.0, 0.0);
    return out;
}
