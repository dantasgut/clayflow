// As matrizes da câmera no referencial das nuvens (spec 044), escritas pelo estágio da câmera depois das do referencial
// dela (a padrão e a de uma função). Requer: structs CameraMatrices, CameraAbsolute; camera_matrices, camera_absolute
// (escrita); position_block.

/** A translação por `d`. */
fn camera_translation(d: vec3f) -> mat4x4f {
    return mat4x4f(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(d, 1.0));
}

/**
 * As matrizes da câmera `slot` no referencial das nuvens (pool `CameraAbsolute`, spec 044, R7): a câmera no centro na
 * horizontal e a altitude absoluta — `(0, y, 0)`, y exato (a altitude é pequena). As posições das nuvens perto da
 * câmera ficam pequenas a qualquer distância da origem; os volumes de ruído recebem o resto exato da posição da câmera
 * pelo período (`cloud_frame.wgsl`), e o planeta fica debaixo da câmera, como no céu.
 */
fn camera_publish_absolute(slot: u32) {
    let m = camera_matrices[slot];
    // Do referencial da câmera ativa ao das nuvens desta câmera: menos a posição dela na horizontal, mais a altitude do
    // referencial (a câmera fica em `(0, altitude dela, 0)`).
    let a = vec3f(-m.position.x, f32(m.block.y) * BLOCK_SIZE + m.origin.y, -m.position.z);
    let to = camera_translation(-a);
    let back = camera_translation(a);
    camera_absolute[slot].view = m.view * to;
    camera_absolute[slot].projection = m.projection;
    camera_absolute[slot].viewProjection = m.viewProjection * to;
    camera_absolute[slot].position = vec4f(m.position.xyz + a, 1.0);
    camera_absolute[slot].unjitteredViewProjection = m.unjitteredViewProjection * to;
    camera_absolute[slot].previousViewProjection = m.previousViewProjection * to;
    camera_absolute[slot].jitter = m.jitter;
    camera_absolute[slot].history = m.history;
    camera_absolute[slot].inverseView = back * m.inverseView;
    camera_absolute[slot].inverseUnjitteredViewProjection = back * m.inverseUnjitteredViewProjection;
    camera_absolute[slot].previousView = m.previousView * to;
    camera_absolute[slot].block = m.block;
    camera_absolute[slot].origin = m.origin;
    camera_absolute[slot].motion = m.motion;
    camera_absolute[slot].shift = vec4f(a, m.shift.w);
}
