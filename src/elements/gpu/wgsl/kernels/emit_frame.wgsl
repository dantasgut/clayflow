// O referencial das partículas de um emissor (spec 044). A função de emissão devolve a partícula no espaço do objeto do
// emissor; ela nasce no mundo pela matriz de mundo da entidade (a posição, a rotação e a escala dela e dos pais) e
// guarda o bloco em que nasceu — a posição é local a esse bloco, exata a qualquer distância da origem. Sem `Transform`,
// a identidade no bloco 0.
// Requer: struct EmitterParams; o recurso `emit_params`; worlds; position_block; NONE.

struct EmitFrame {
    /** A matriz de mundo da entidade (a translação local ao bloco `block`). */
    world: mat4x4f,
    block: vec3i,
}

fn emit_frame() -> EmitFrame {
    if (emit_params.transform_slot == NONE) {
        return EmitFrame(
            mat4x4f(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0),
            vec3i(0),
        );
    }
    let w = worlds[emit_params.transform_slot];
    return EmitFrame(w.world, w.block.xyz);
}
