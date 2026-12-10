// O uniforme das nuvens do quadro, montado na GPU (spec 041; spec 042: nada na CPU por quadro). A CPU envia, quando a
// camada, o céu ou uma função mudam, o registro `cloud_inputs` com o que vem da cena (a casca, a qualidade, o vento, o
// slot da luz direcional das nuvens, as assinaturas); este kernel acrescenta o que muda a cada quadro — o tempo, a câmera
// ativa e o sol — e grava o registro inteiro em `cloud_frame`, que o estágio copia para o uniforme `clouds`:
//   - os deslocamentos do vento (vento × tempo) reduzidos ao período dos volumes;
//   - o quadrado de cobertura e a grade do cache de espalhamento encaixados na câmera, no referencial das nuvens;
//   - a base do plano do mapa visto do sol (a rotação mínima de +y ao sol), o pivô que anda com o vento e a câmera nele;
//   - a câmera no referencial do vento em duas partes, por grade; o quadro do relógio e a duração do quadro.
// O referencial das nuvens (spec 044, R7): a câmera no centro na horizontal, a altitude absoluta (`camera_absolute.wgsl`).
// O que é do vento (a cobertura, o cache de espalhamento, o volume de τ, o pivô do mapa visto do sol) fica no referencial
// do vento, e a câmera nele vai em duas partes por grade (T048b): a célula inteira da câmera e o resto dentro dela, pela
// conta inteira (`wide_int`) — o texel do mapa de cobertura, a célula do volume de τ, as células dos campos da cobertura
// e do tipo, o centro do cache de espalhamento, a célula do pivô e o texel do quadrado do tempo. Quem lê soma o ponto
// (pequeno, no referencial das nuvens) ao resto: nenhuma conta passa pela posição absoluta em f32. `coverageMap.xy` (a
// câmera no referencial do vento em f32) fica só para as funções da cena (a de cobertura e a de pressão recebem o ponto
// em metros). Os volumes de ruído (a forma, o detalhe, a bigorna) recebem nos deslocamentos o resto exato da posição
// da câmera pelo período: a densidade exata longe da origem.
// Uma invocação. Requer: Cloud, cloud_inputs, cloud_frame, time, cameras, active_camera, lights, NONE,
// CLOUD_SHADOW_PIVOT, CLOUD_SUN_VOLUME_PAGE_SHIFT, CLOUD_COVERAGE_FIELD_CELL, CLOUD_TYPE_FIELD_CELL, position_block,
// wide_int.

// O resto positivo de `v` no período `period` (o volume é periódico: a redução não salta).
fn cloud_frame_wrap(v: f32, period: f32) -> f32 {
    return v - floor(v / period) * period;
}

@compute @workgroup_size(1)
fn cloud_frame_main() {
    var c = cloud_inputs;
    let t = time.simulated;
    // A posição absoluta da câmera em f32 (spec 044): o que é do vento (escala de km); a altitude, exata.
    let cam = cameras[active_camera.slot];
    // A câmera no referencial de (`block`, `origin`) — o da câmera ativa da cena: 0 nela; na câmera de outra vista
    // (spec 044, US6), a diferença exata entre as duas (a posição menos a translação destas matrizes).
    let at = cam.position.xyz - cam.shift.xyz;
    let eye = block_absolute(cam.block.xyz, cam.origin.xyz) + at;
    // A câmera em duas partes, para o resto exato pelos períodos dos volumes (x e z).
    let ex = wi_add(wi_position(cam.block.x, cam.origin.x), wi_fixed(at.x, WI_FRAC));
    let ez = wi_add(wi_position(cam.block.z, cam.origin.z), wi_fixed(at.z, WI_FRAC));
    let wind = c.wind.zw;
    let speed = length(wind);
    // A cobertura anda com o vento; a câmera no referencial das nuvens.
    let drift = wind * t;
    let local = eye.xz - drift;
    let shape_period = c.shape.w;
    let detail_period = c.detail.w;
    // No referencial das nuvens o ponto é o absoluto menos a câmera na horizontal: o deslocamento do volume perde o resto
    // da câmera pelo período (exato).
    let es = vec2f(wi_cell(ex, shape_period).rest, wi_cell(ez, shape_period).rest);
    let ed = vec2f(wi_cell(ex, detail_period).rest, wi_cell(ez, detail_period).rest);
    c.shape = vec4f(
        cloud_frame_wrap(cloud_frame_wrap(drift.x, shape_period) - es.x, shape_period),
        0.0,
        cloud_frame_wrap(cloud_frame_wrap(drift.y, shape_period) - es.y, shape_period),
        shape_period,
    );
    // O detalhe anda com o vento e deriva para cima a 0,1·|vento|.
    c.detail = vec4f(
        cloud_frame_wrap(cloud_frame_wrap(drift.x, detail_period) - ed.x, detail_period),
        cloud_frame_wrap(0.1 * speed * t, detail_period),
        cloud_frame_wrap(cloud_frame_wrap(drift.y, detail_period) - ed.y, detail_period),
        detail_period,
    );
    // A bigorna, levada pelo vento da alta troposfera (`anvil.xy` = cisalhamento × vento).
    c.anvil = vec4f(
        c.anvil.xy,
        cloud_frame_wrap(cloud_frame_wrap(c.anvil.x * t, shape_period) - es.x, shape_period),
        cloud_frame_wrap(cloud_frame_wrap(c.anvil.y * t, shape_period) - es.y, shape_period),
    );
    c.coverageMap = vec4f(local, c.coverageMap.z, t);
    // A câmera no referencial do vento em duas partes exatas: a posição dela menos o deslocamento do vento, em ponto
    // fixo, dividida em células de um bloco.
    let fx = wi_sub(ex, wi_fixed(drift.x, WI_FRAC));
    let fz = wi_sub(ez, wi_fixed(drift.y, WI_FRAC));
    let wx = wi_cell(fx, BLOCK_SIZE);
    let wz = wi_cell(fz, BLOCK_SIZE);
    // O centro da grade do cache de espalhamento: a célula de `snap` mais perto da câmera (inteira) e a câmera nela.
    let snap = c.scatterParams.w;
    let sx = wi_cell(wi_add(fx, wi_fixed(0.5 * snap, WI_FRAC)), snap);
    let sz = wi_cell(wi_add(fz, wi_fixed(0.5 * snap, WI_FRAC)), snap);
    c.eyeCell = vec4i(wx.index, wz.index, sx.index, sz.index);
    c.eyeRest = vec4f(wx.rest, wz.rest, 0.0, 0.0);
    c.scatterGrid = vec4f(0.5 * snap - sx.rest, 0.5 * snap - sz.rest, c.scatterGrid.zw);
    c.scatterWork = vec4u(c.scatterWork.xy, time.frame, c.scatterWork.w);
    // O texel do nível 0 do mapa de cobertura e a célula do nível 0 do volume de τ até o sol (0 com ele desligado).
    let tx = wi_cell(fx, c.coverageOffset.z);
    let tz = wi_cell(fz, c.coverageOffset.z);
    var vx = WiCell(0, 0.0);
    var vz = WiCell(0, 0.0);
    if (c.sunVolume.x > 0.0) {
        vx = wi_cell(fx, c.sunVolume.x);
        vz = wi_cell(fz, c.sunVolume.x);
    }
    c.windCell = vec4i(tx.index, tz.index, vx.index, vz.index);
    c.windRest = vec4f(tx.rest, tz.rest, vx.rest, vz.rest);
    // A página da câmera no nível 0 do volume de τ até o sol.
    c.sunVolumeGrid = vec4u(
        bitcast<vec2u>(vec2i(vx.index, vz.index) >> vec2u(CLOUD_SUN_VOLUME_PAGE_SHIFT)),
        c.sunVolumeGrid.zw,
    );
    // As células das oitavas mais finas dos campos da cobertura e do tipo.
    let cx = wi_cell(fx, CLOUD_COVERAGE_FIELD_CELL);
    let cz = wi_cell(fz, CLOUD_COVERAGE_FIELD_CELL);
    let yx = wi_cell(fx, CLOUD_TYPE_FIELD_CELL);
    let yz = wi_cell(fz, CLOUD_TYPE_FIELD_CELL);
    c.fieldCell = vec4i(cx.index, cz.index, yx.index, yz.index);
    c.fieldRest = vec4f(cx.rest, cz.rest, yx.rest, yz.rest);
    // O quadrado do tempo: centrado na câmera, encaixado no texel dele no mundo. O centro de agora e o do quadro
    // anterior (a câmera de antes pelo deslocamento exato dela), os dois no referencial das nuvens de agora.
    c.weatherCenter = vec4f(0.0);
    if (c.weatherMap.y > 0.0) {
        let texel = c.weatherMap.z / c.weatherMap.y;
        let half = wi_fixed(0.5 * texel, WI_FRAC);
        let nx = wi_cell(wi_add(ex, half), texel);
        let nz = wi_cell(wi_add(ez, half), texel);
        let bx = wi_cell(wi_add(wi_sub(ex, wi_fixed(cam.motion.x, WI_FRAC)), half), texel);
        let bz = wi_cell(wi_add(wi_sub(ez, wi_fixed(cam.motion.z, WI_FRAC)), half), texel);
        let now = vec2f(0.5 * texel - nx.rest, 0.5 * texel - nz.rest);
        c.weatherCenter = vec4f(now, now + vec2f(f32(bx.index - nx.index), f32(bz.index - nz.index)) * texel);
    }
    c.coverageOffset = vec4f(drift, c.coverageOffset.zw);
    // A luz direcional das nuvens (spec 042, T089: a que a camada indica, o sol do céu por padrão), lida da luz pelo
    // slot — a direção para ela, a iluminância (cor × lux) e o raio angular do disco; sem luz, o zênite e apagada.
    var given = vec3f(0.0);
    var lux = vec4f(0.0);
    if (c.sunLight.x != NONE && c.sunLight.x < arrayLength(&lights)) {
        let source = lights[c.sunLight.x];
        given = -source.direction.xyz;
        lux = vec4f(source.color.rgb * source.intensity, source.source.x);
    }
    let sun = select(vec3f(0.0, 1.0, 0.0), given / max(length(given), 1.0e-9), length(given) > 1.0e-9);
    // O plano do mapa visto do sol: a base pela rotação mínima de +y ao sol (contínua com o sol andando).
    let k = 1.0 / max(1.0 + sun.y, 1.0e-6);
    let right = vec3f(sun.y + sun.z * sun.z * k, -sun.x, -sun.x * sun.z * k);
    let up = cross(sun, right);
    // O pivô anda com o vento mais a célula da grade do pivô que contém a câmera no referencial das nuvens.
    let px = wi_cell(wi_add(fx, wi_fixed(0.5 * CLOUD_SHADOW_PIVOT, WI_FRAC)), CLOUD_SHADOW_PIVOT);
    let pz = wi_cell(wi_add(fz, wi_fixed(0.5 * CLOUD_SHADOW_PIVOT, WI_FRAC)), CLOUD_SHADOW_PIVOT);
    let cell = vec2i(px.index, pz.index);
    let in_cell = vec2f(px.rest, pz.rest) - 0.5 * CLOUD_SHADOW_PIVOT;
    // O pivô no referencial das nuvens: a câmera está a `in_cell` dele na horizontal.
    let pivot = vec3f(-in_cell.x, 0.0, -in_cell.y);
    let rel = vec3f(in_cell.x, eye.y, in_cell.y);
    // O centro das janelas no plano: a câmera, levada em cima até o meio da faixa entre o chão e o topo da casca.
    let band = (max(eye.y, c.shell.z) + 1000.0 + min(eye.y, 0.0) - 1000.0) * 0.5 - eye.y;
    c.sunFrame = vec4f(pivot, 0.0);
    c.sunRight = vec4f(right, dot(rel, right));
    c.sunUp = vec4f(up, dot(rel, up) + band * up.y);
    c.sunDir = vec4f(sun, 0.0);
    c.sunLux = lux;
    c.sunPages = vec4u(c.sunPages.xy, bitcast<vec2u>(cell));
    c.march = vec4u(c.march.xy, time.frame, c.march.w);
    c.timing = vec4f(time.dt, c.timing.yzw);
    // A câmera no referencial das nuvens: no centro na horizontal, na altitude dela.
    c.eye = vec4f(0.0, eye.y, 0.0, 0.0);
    cloud_frame[0] = c;
}
