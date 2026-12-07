// O uniforme das nuvens do quadro, montado na GPU (spec 041; spec 042: nada na CPU por quadro). A CPU envia, quando a
// camada, o céu ou uma função mudam, o registro `cloud_inputs` com o que vem da cena (a casca, a qualidade, o vento, o
// slot da luz direcional das nuvens, as assinaturas); este kernel acrescenta o que muda a cada quadro — o tempo, a câmera
// ativa e o sol — e grava o registro inteiro em `cloud_frame`, que o estágio copia para o uniforme `clouds`:
//   - os deslocamentos do vento (vento × tempo) reduzidos ao período dos volumes;
//   - o quadrado de cobertura e a grade do cache de espalhamento encaixados na câmera, no referencial das nuvens;
//   - a base do plano do mapa visto do sol (a rotação mínima de +y ao sol), o pivô que anda com o vento e a câmera nele;
//   - a página da câmera no volume de τ até o sol; o quadro do relógio e a duração do quadro.
// Uma invocação. Requer: Cloud, cloud_inputs, cloud_frame, time, cameras, active_camera, lights, NONE,
// CLOUD_SHADOW_PIVOT, CLOUD_SUN_VOLUME_PAGE_SIZE.

// O resto positivo de `v` no período `period` (o volume é periódico: a redução não salta).
fn cloud_frame_wrap(v: f32, period: f32) -> f32 {
    return v - floor(v / period) * period;
}

@compute @workgroup_size(1)
fn cloud_frame_main() {
    var c = cloud_inputs;
    let t = time.simulated;
    // A posição absoluta da câmera (spec 044): as nuvens calculam no mundo absoluto.
    let cam = cameras[active_camera.slot];
    let eye = block_absolute(cam.block.xyz, cam.origin.xyz);
    let wind = c.wind.zw;
    let speed = length(wind);
    // A cobertura anda com o vento; a câmera no referencial das nuvens.
    let drift = wind * t;
    let local = eye.xz - drift;
    let shape_period = c.shape.w;
    let detail_period = c.detail.w;
    c.shape = vec4f(cloud_frame_wrap(drift.x, shape_period), 0.0, cloud_frame_wrap(drift.y, shape_period), shape_period);
    // O detalhe anda com o vento e deriva para cima a 0,1·|vento|.
    c.detail = vec4f(
        cloud_frame_wrap(drift.x, detail_period),
        cloud_frame_wrap(0.1 * speed * t, detail_period),
        cloud_frame_wrap(drift.y, detail_period),
        detail_period,
    );
    // A bigorna, levada pelo vento da alta troposfera (`anvil.xy` = cisalhamento × vento).
    c.anvil = vec4f(
        c.anvil.xy,
        cloud_frame_wrap(c.anvil.x * t, shape_period),
        cloud_frame_wrap(c.anvil.y * t, shape_period),
    );
    c.coverageMap = vec4f(local, c.coverageMap.z, t);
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
    let cell = vec2i(floor(local / CLOUD_SHADOW_PIVOT + 0.5));
    let pivot = vec3f(drift.x + f32(cell.x) * CLOUD_SHADOW_PIVOT, 0.0, drift.y + f32(cell.y) * CLOUD_SHADOW_PIVOT);
    let in_cell = local - vec2f(cell) * CLOUD_SHADOW_PIVOT;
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
    c.eye = vec4f(eye, 0.0);
    // O centro da grade do cache de espalhamento: a câmera no referencial das nuvens, encaixada, e de volta ao mundo.
    let snap = c.scatterParams.w;
    let scatter_local = floor(local / snap + 0.5) * snap;
    c.scatterGrid = vec4f(scatter_local + drift, c.scatterGrid.zw);
    c.scatterMemory = vec4f(c.scatterMemory.xy, scatter_local);
    c.scatterWork = vec4u(c.scatterWork.xy, time.frame, c.scatterWork.w);
    // A página da câmera no nível 0 do volume de τ até o sol.
    c.sunVolumeGrid = vec4u(bitcast<vec2u>(vec2i(floor(local / CLOUD_SUN_VOLUME_PAGE_SIZE))), c.sunVolumeGrid.zw);
    cloud_frame[0] = c;
}
