// O referencial do mapa de sombra virtual sem câmera (spec 034, T060): os níveis em volta da origem e a vista-projeção
// zero (a reserva grossa sem o teste do frustum). Requer: shadow_matrix.

@compute @workgroup_size(WORKGROUP_SIZE)
fn shadow_matrix_origin_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    // Sem câmera: o plano distante a 100 m e um milésimo de radiano por pixel.
    let views = max(shadow_params.views, 1u);
    let idx = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    shadow_matrix_write(idx / views, idx % views, vec3f(0.0), mat4x4f(), vec3f(100.0, 1.0e-3, 0.0), vec4i(0),
        vec3f(0.0));
}
