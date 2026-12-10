// Câmeras com função `camera` do usuário (spec 009): depois da composição de todas as câmeras, cada câmera do grupo
// recebe a vista e a projeção da função dela (com o tempo simulado do relógio da cena, `time.simulated`); viewProjection e posição de mundo como no estágio
// padrão. Cada entrada do grupo (`CameraFnEntry`) traz o slot da câmera, o da matriz de mundo e o do registro da função
// no pool da forma dela (spec 031). Saída com valor não finito mantém as matrizes do estágio padrão.
// Requer: structs Camera, CameraMatrices, WorldTransform, CameraFnEntry, CameraFnGroup; camera_point_types;
// camera_fn (ponto); xform_affine, xform_projective.

@compute @workgroup_size(WORKGROUP_SIZE)
fn camera_compose_fn_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= camera_fn_group.count) { return; }
    let e = camera_fn_list[camera_fn_group.first + i];
    let p = camera_params[e.camera];
    // O referencial é a câmera (spec 044): a função recebe a matriz de mundo dela sem a translação.
    var world = worlds[e.world].world;
    world[3] = vec4f(0.0, 0.0, 0.0, 1.0);
    let aspect = select(p.aspect, camera_fn_group.canvas_aspect, p.aspectMode == 0u);
    let out = camera_fn(p, world, aspect, camera_fn_params(e.record), time.simulated);
    if (!finite_mat4(out.view) || !finite_mat4(out.projection)) { return; }
    // A anterior já foi guardada pelo estágio padrão neste quadro: só as matrizes da função, com o mesmo deslocamento.
    let jittered = camera_shift(out.projection, camera_matrices[e.camera].jitter.xy);
    // A posição da câmera no referencial do quadro (0 na ativa; a diferença exata das câmeras nas outras, que o estágio
    // padrão já publicou): a vista da função leva essa translação.
    var view = out.view;
    view[3] = out.view * vec4f(-camera_matrices[e.camera].position.xyz, 1.0);
    camera_matrices[e.camera].view = view;
    // A vista de uma função não é garantidamente rígida: a inversa afim.
    camera_matrices[e.camera].inverseView = affine_inverse(view);
    camera_matrices[e.camera].projection = jittered;
    camera_matrices[e.camera].viewProjection = jittered * view;
    let unjittered = out.projection * view;
    camera_matrices[e.camera].unjitteredViewProjection = unjittered;
    camera_matrices[e.camera].inverseUnjitteredViewProjection = projective_inverse(unjittered);
    camera_publish_absolute(e.camera);
}
