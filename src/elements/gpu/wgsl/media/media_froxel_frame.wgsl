// Os parâmetros dos froxels do quadro, montados na GPU (spec 033, R12; spec 042: nada na CPU por quadro). A CPU envia,
// quando a cena muda, o registro `froxel_inputs` (a grade, o plano próximo, o alcance do meio contínuo, as contagens);
// este kernel acrescenta o que muda a cada quadro e grava o registro em `froxel_frame`, que o estágio copia para o
// uniforme `froxels`:
//   - a última fatia: até o canto mais distante dos volumes de névoa visto da câmera ativa, arredondada para cima em
//     passos de `FROXEL_FAR_STEP` (a câmera andando não muda as fatias a cada quadro), até o plano distante da câmera;
//     com o meio contínuo, até o alcance dele;
//   - o deslocamento das amostras (Halton 2, 3, 5 pelo quadro do relógio) e o tempo simulado;
//   - a validade do histórico: a fatia anterior dele foi escrita no quadro anterior (o bit 0 de `counts.w`: a idade
//     que a série temporal guarda) e o registro do quadro anterior (a fatia de atraso 1 da série deste registro) tem
//     a mesma última fatia e a mesma grade.
//   - o corte das células atrás da geometria (spec 044, L14; o bit 0 de `counts.z`): vale com o alcance do quadro
//     anterior escrito, sem corte de câmera, e a câmera tendo andado no máximo uma coluna da grade desde ele — nos
//     quatro cantos e no centro da tela, na profundidade mais perto da tela (onde a translação anda mais) e longe (a
//     rotação). Andando mais, a injeção refaz a grade inteira no quadro.
// Uma invocação. Requer: froxel_reach_prev, Froxels, froxel_inputs, froxel_frame, froxel_frame_previous, fog_media, time, cameras,
// camera_params, active_camera, sample_halton, FROXEL_FAR_STEP, FROXEL_FAR_FOGS.

@compute @workgroup_size(1)
fn froxel_frame_main() {
    var f = froxel_inputs;
    // Os centros dos volumes em duas partes (spec 044): a diferença exata até a câmera.
    let cam = cameras[active_camera.slot];
    let camera_far = camera_params[active_camera.slot].far;
    let near = f.depth.x;
    let range = f.depth.y;
    var far = near * 4.0;
    // Os volumes de névoa do buffer dos meios (um registro de 8 vec4f cada, depois do cabeçalho): o centro e a extensão.
    let fogs = min(min(f.counts.x, FROXEL_FAR_FOGS), (arrayLength(&fog_media) - 1u) / 8u);
    for (var k = 0u; k < fogs; k++) {
        let b = 1u + k * 8u;
        let block = bitcast<vec3i>(vec3u(bitcast<vec4u>(fog_media[b]).w, bitcast<vec4u>(fog_media[b + 7u]).zw));
        let reach = abs(relative_point(block, fog_media[b + 1u].xyz, cam.block.xyz, cam.origin.xyz))
            + fog_media[b + 2u].xyz;
        far = max(far, length(reach));
    }
    far = min(far, camera_far);
    let steps = ceil(log(far / near) / log(FROXEL_FAR_STEP));
    far = near * pow(FROXEL_FAR_STEP, steps);
    // O meio contínuo até o alcance dele (fixo: as fatias não mudam com a câmera andando), até o plano distante.
    if (range > 0.0) { far = max(far, min(range, camera_far)); }
    let previous = froxel_frame_previous[0];
    // O bit 0 vem da série do histórico: a fatia anterior dele foi escrita no quadro imediatamente anterior — e este
    // registro é escrito no mesmo despacho, então o anterior daqui é desse mesmo quadro. A série é quem conta os quadros.
    let valid = (f.counts.w & 1u) == 1u && previous.depth.y == far && all(previous.grid == f.grid);
    let n = time.frame + 1u;
    f.depth = vec4f(near, far, log(far / near), f.depth.w);
    f.frame = vec4f(sample_halton(n, 2u), sample_halton(n, 3u), sample_halton(n, 5u), time.simulated);
    // w: bit 0, o histórico vale; bit 1 (da CPU), o alcance do quadro anterior foi escrito.
    var cull = (f.counts.w & 2u) != 0u && cam.history.x == 0.0;
    if (cull) {
        let nearest = textureLoad(froxel_reach_prev, vec2u(0u, f.grid.y), 0).w;
        for (var k = 0u; k < 10u; k++) {
            let ndc = select(vec2f(select(-1.0, 1.0, (k & 1u) != 0u), select(-1.0, 1.0, (k & 2u) != 0u)), vec2f(0.0),
                k >= 8u);
            let z = select(1e-6, clamp(nearest, 1e-6, 1.0), (k & 4u) != 0u || k == 9u);
            let w = cam.inverseUnjitteredViewProjection * vec4f(ndc, z, 1.0);
            let before = cam.previousViewProjection * vec4f(w.xyz / w.w, 1.0);
            let moved = abs(before.xy / before.w - ndc) * 0.5 * vec2f(f.grid.xy);
            cull = cull && before.w > 0.0 && max(moved.x, moved.y) <= 1.0;
        }
    }
    // z: bit 0, o corte das células atrás da geometria vale no quadro.
    f.counts = vec4u(f.counts.xy, select(0u, 1u, cull), select(0u, 1u, valid) | (f.counts.w & 2u));
    froxel_frame[0] = f;
}
