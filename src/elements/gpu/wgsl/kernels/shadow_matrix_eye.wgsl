// O referencial do mapa de sombra virtual com a câmera ativa (spec 034, T060): a posição e a vista-projeção dela (pool das
// matrizes) e a lente dela (o plano distante e o pixel na tela, dos parâmetros da câmera e da altura do alvo).
// Requer: shadow_matrix, struct CameraMatrices, `shadow_cameras`, camera_params, active_camera.

@compute @workgroup_size(WORKGROUP_SIZE)
fn shadow_matrix_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let c = shadow_cameras[active_camera.slot];
    let p = camera_params[active_camera.slot];
    // O pixel da câmera (o nível das vistas em perspectiva pela resolução na tela): o ângulo de um pixel na câmera em
    // perspectiva, o tamanho dele na ortográfica.
    let height = max(shadow_params.canvas_height, 1.0);
    let ortho = p.projection == 1u;
    let lens = vec3f(p.far, select(2.0 * tan(0.5 * p.fov) / height, 0.0, ortho), select(0.0, p.orthoHeight / height, ortho));
    shadow_matrix_write(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, c.position.xyz, c.viewProjection, lens, c.block,
        c.origin.xyz);
}
