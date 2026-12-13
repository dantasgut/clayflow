// Leitura do índice das formas (`collision_layout.wgsl`). Requer: o recurso `collision_index` (`array<u32>`).

fn collision_head(word: u32) -> u32 {
    return collision_index[word];
}

fn collision_shape_word(k: u32, word: u32) -> u32 {
    return collision_index[COLLISION_INDEX_HEADER + k * COLLISION_SHAPE_WORDS + word];
}

fn collision_shape_vec(k: u32, word: u32) -> vec3f {
    let at = COLLISION_INDEX_HEADER + k * COLLISION_SHAPE_WORDS + word;
    return bitcast<vec3f>(vec3u(collision_index[at], collision_index[at + 1u], collision_index[at + 2u]));
}

fn collision_shape_vec4(k: u32, word: u32) -> vec4f {
    let at = COLLISION_INDEX_HEADER + k * COLLISION_SHAPE_WORDS + word;
    return bitcast<vec4f>(vec4u(
        collision_index[at], collision_index[at + 1u], collision_index[at + 2u], collision_index[at + 3u],
    ));
}

fn collision_shape_block(k: u32) -> vec3i {
    let at = COLLISION_INDEX_HEADER + k * COLLISION_SHAPE_WORDS + COLLISION_WORD_BLOCK;
    return bitcast<vec3i>(vec3u(collision_index[at], collision_index[at + 1u], collision_index[at + 2u]));
}

// O corpo dono da forma `k` (`NONE`: parada).
fn collision_shape_owner(k: u32) -> u32 {
    return collision_shape_word(k, COLLISION_WORD_OWNER);
}

// A superfície física da forma `k` (a entrada na tabela das `SurfacePhysics`; 0 a padrão).
fn collision_shape_surface(k: u32) -> u32 {
    return collision_shape_word(k, COLLISION_WORD_SURFACE);
}

// A célula da forma `k` na grade (a do canto mínimo no nível dela).
fn collision_shape_cell(k: u32, level: u32) -> vec3i {
    return collision_cell_of(collision_shape_vec(k, COLLISION_WORD_MIN), collision_shape_block(k), level);
}
