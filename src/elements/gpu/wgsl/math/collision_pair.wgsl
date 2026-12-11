// Os pares candidatos entre formas (spec 046, R4), para o solver de corpos com formas: cada forma de um corpo que se
// move contra as formas de caixa finita cuja caixa toca a dela, alargada pela margem do movimento do subpasso
// (`margin_scale · (|v| + |ω|·R) · dt_sub + skin`, com a velocidade do subpasso — a mesma da profundidade preditiva da
// fase estreita). Um par é (o corpo dono da forma A, o slot da forma B no pool do tipo dela), numa lista por tipo de B,
// com teto e contador de estouro. Os planos e as superfícies não entram: são testados contra todos os corpos.
// O filtro: formas do mesmo corpo não formam par; a camada de uma tem de estar na máscara da outra.
// Aqui, o que as estruturas da fase larga têm em comum: quem gera par, a margem (e a maior do subpasso,
// `pair_counts.margin`), o filtro e o toque das caixas (`collision_pair_hits`) e a gravação do par. Os mesmos pares saem das três estruturas (`collision_pairs.wgsl`, `collision_pairs_sweep.wgsl`,
// `collision_pairs_tree.wgsl`), escolhidas pela cena medida.
//
// Requer: `collision_index_read` (o índice das formas), `position_block`, `collider_bodies`, `collision_pairs` (os
// parâmetros), `pair_counts`, `box_pairs`, `sphere_pairs`, `time`.

// A forma `k` é de um corpo que se move? Devolve o corpo (`NONE`: não gera pares).
fn collision_pair_body(k: u32) -> u32 {
    if (collision_shape_word(k, COLLISION_WORD_LEVEL) == NONE) { return NONE; }
    let owner = collision_shape_owner(k);
    if (owner == NONE) { return NONE; }
    // Corpo fixo não gera contato (a fase estreita descarta inv_mass = 0).
    if (collider_bodies[owner].pos.w == 0.0) { return NONE; }
    return owner;
}

// A margem do movimento do corpo `owner` neste subpasso, para uma forma de caixa `[lo, hi]`.
fn collision_pair_margin(owner: u32, lo: vec3f, hi: vec3f) -> f32 {
    let body = collider_bodies[owner];
    let radius = 0.5 * length(hi - lo);
    let speed = length(body.vel.xyz) + length(body.omega.xyz) * radius;
    return collision_pairs.margin_scale * speed * time_substep_dt(collision_pairs.substeps) + collision_pairs.skin;
}

// O lado de um par que gera contato: a forma de um corpo que se move, com o que o teste contra cada candidata usa — a
// caixa já alargada pela margem do subpasso, o bloco e o filtro —, lido uma vez por forma (não a cada candidata).
struct CollisionPairSide {
    shape: u32,
    body: u32,
    block: vec3i,
    lo: vec3f,
    hi: vec3f,
    layer: u32,
    mask: u32,
}

fn collision_pair_side(a: u32, body: u32, margin: f32) -> CollisionPairSide {
    return CollisionPairSide(
        a, body, collision_shape_block(a),
        collision_shape_vec(a, COLLISION_WORD_MIN) - vec3f(margin),
        collision_shape_vec(a, COLLISION_WORD_MAX) + vec3f(margin),
        collision_shape_word(a, COLLISION_WORD_LAYER), collision_shape_word(a, COLLISION_WORD_MASK),
    );
}

// A forma `b` forma par com o lado `s`? O filtro (outra forma, de caixa finita, de outro corpo, com a camada de cada
// uma na máscara da outra) e o toque das caixas, no referencial do bloco do lado (a mesma conta da consulta das
// formas, `collision_near_reaches`): a decisão é a mesma em qualquer estrutura.
fn collision_pair_hits(s: CollisionPairSide, b: u32) -> bool {
    if (b == s.shape || collision_shape_word(b, COLLISION_WORD_LEVEL) == NONE) { return false; }
    if (collision_shape_owner(b) == s.body) { return false; }
    if ((s.layer & collision_shape_word(b, COLLISION_WORD_MASK)) == 0u
        || (collision_shape_word(b, COLLISION_WORD_LAYER) & s.mask) == 0u) { return false; }
    let other = collision_shape_block(b);
    let b_lo = relative_point(other, collision_shape_vec(b, COLLISION_WORD_MIN), s.block, vec3f(0.0));
    let b_hi = relative_point(other, collision_shape_vec(b, COLLISION_WORD_MAX), s.block, vec3f(0.0));
    return all(s.hi >= b_lo) && all(s.lo <= b_hi);
}

// O par no sentido contrário, descoberto por quem percorre: a forma `b`, se é de um corpo que se move, contra `a`.
fn collision_pair_back(b: u32, a: u32) {
    let body = collision_pair_body(b);
    if (body == NONE) { return; }
    if (collision_pair_hits(collision_pair_side(b, body, collision_pair_margin_of(b, body)), a)) {
        collision_pair_emit(body, a);
    }
}

// A margem do movimento da forma `a` do corpo `body` neste subpasso.
fn collision_pair_margin_of(a: u32, body: u32) -> f32 {
    return collision_pair_margin(body, collision_shape_vec(a, COLLISION_WORD_MIN),
        collision_shape_vec(a, COLLISION_WORD_MAX));
}

fn collision_pair_emit(body: u32, b: u32) {
    let kind = collision_shape_word(b, COLLISION_WORD_TYPE);
    // As listas são as das formas que a fase estreita do solver testa (caixa, esfera).
    if (kind != COLLISION_SHAPE_BOX && kind != COLLISION_SHAPE_SPHERE) { return; }
    let is_box = kind == COLLISION_SHAPE_BOX;
    let slot = collision_shape_word(b, COLLISION_WORD_SLOT);
    var k: u32;
    if (is_box) { k = atomicAdd(&pair_counts.boxes, 1u); } else { k = atomicAdd(&pair_counts.spheres, 1u); }
    if (k >= collision_pairs.pair_capacity) {
        atomicAdd(&pair_counts.overflow, 1u);
        return;
    }
    if (is_box) {
        box_pairs[k] = CandidatePair(body, slot);
    } else {
        sphere_pairs[k] = CandidatePair(body, slot);
    }
}

// O referencial das estruturas que guardam coordenadas em f32 (a varredura, a árvore): o bloco da primeira forma de
// caixa finita — perto das formas, a qualquer distância da origem.
fn collision_pair_frame() -> vec3i {
    let first = min(collision_head(COLLISION_HEAD_HEAD_END), collision_head(COLLISION_HEAD_COUNT) - 1u);
    return collision_shape_block(first);
}
