// As matrizes da câmera no referencial absoluto em f32 (spec 044), escritas pelo estágio da câmera depois das do
// referencial dela (a padrão e a de uma função). Requer: structs CameraMatrices, CameraAbsolute; camera_matrices,
// camera_absolute (escrita); position_block.

/** A translação por `d`. */
fn camera_translation(d: vec3f) -> mat4x4f {
    return mat4x4f(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(d, 1.0));
}

/**
 * As matrizes da câmera `slot` no referencial absoluto em f32 (pool `CameraAbsolute`, spec 044): as do referencial da
 * câmera com a translação pela posição absoluta dela. Para quem ainda calcula no mundo absoluto (as nuvens) até os
 * índices inteiros da fase 6.
 */
fn camera_publish_absolute(slot: u32) {
    let m = camera_matrices[slot];
    let a = block_absolute(m.block.xyz, m.origin.xyz);
    let to = camera_translation(-a);
    let back = camera_translation(a);
    camera_absolute[slot].view = m.view * to;
    camera_absolute[slot].projection = m.projection;
    camera_absolute[slot].viewProjection = m.viewProjection * to;
    camera_absolute[slot].position = vec4f(a, 1.0);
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
}
