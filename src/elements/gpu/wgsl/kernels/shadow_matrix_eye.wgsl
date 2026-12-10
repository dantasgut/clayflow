// O referencial do mapa de sombra virtual com a câmera ativa (spec 034, T060): a posição e a vista-projeção dela (pool das
// matrizes) e a lente dela (o plano distante e o pixel na tela, dos parâmetros da câmera e da altura do alvo).
// Requer: shadow_matrix, struct CameraMatrices, `shadow_cameras`, camera_params, active_camera.

@compute @workgroup_size(WORKGROUP_SIZE)
fn shadow_matrix_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    // Um referencial por luz e por vista do quadro (spec 044, US6): a vista `j` com a câmera dela (a 0, a ativa).
    let views = max(shadow_params.views, 1u);
    let idx = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let j = idx % views;
    var slot = active_camera.slot;
    if (j > 0u) {
        let row = array<vec4u, 4>(shadow_params.cameras0, shadow_params.cameras1, shadow_params.cameras2,
            shadow_params.cameras3)[min(j >> 2u, 3u)];
        slot = row[j & 3u];
    }
    if (slot == NONE) {
        shadow_matrix_clear(idx / views, j);
        return;
    }
    let c = shadow_cameras[slot];
    let p = camera_params[slot];
    // O pixel da câmera (o nível das vistas em perspectiva pela resolução na tela): o ângulo de um pixel na câmera em
    // perspectiva, o tamanho dele na ortográfica.
    let height = max(select(shadow_params.canvas_height, p.targetSize.y, p.targetSize.y > 0.0), 1.0);
    let ortho = p.projection == 1u;
    let lens = vec3f(p.far, select(2.0 * tan(0.5 * p.fov) / height, 0.0, ortho), select(0.0, p.orthoHeight / height, ortho));
    shadow_matrix_write(idx / views, j, c.position.xyz, c.viewProjection, lens, c.block, c.origin.xyz);
}
