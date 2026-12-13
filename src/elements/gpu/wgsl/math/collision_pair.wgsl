// Os pares candidatos entre formas (spec 046, R4 e R6), para o solver de corpos com formas. Um par é (forma A, forma
// B), uma vez por par: A é de um corpo que se move; se B também, A é a de menor índice. As caixas das duas se tocam com
// a margem do par — a soma das margens de movimento das duas no intervalo (`margin_scale · (|v| + |ω|·R) · dt +
// skin`; o intervalo é o tempo entre duas procuras de pares — o passo dividido por `collision_pairs.substeps`: o
// solver de corpos procura uma vez por passo, e a margem cobre o quanto as formas podem se aproximar nele). Formas do mesmo corpo não
// formam par, nem as de corpos ligados por junta; a camada de uma tem de estar na máscara da outra. Os planos e as superfícies não entram: a fase estreita
// os testa contra todas as formas dos corpos que se movem.
//
// Cada par vai para a lista da classe do teste dele (a tabela de classes), com teto e contador de estouro:
//   ponto — uma das formas é esfera; segmento — uma é cápsula (e nenhuma é esfera); poliedros — caixa e casco de
//   poucas arestas, sem arredondamento; convexos — o resto.
//
// Aqui, o que as estruturas da fase larga têm em comum (a decisão do par e a gravação); os mesmos pares saem das três
// (`collision_pairs.wgsl`, `collision_pairs_sweep.wgsl`, `collision_pairs_tree.wgsl`), escolhidas pela cena medida.
//
// Requer: `collision_index_read` (o índice das formas), `collision_hull` (a arena de cascos), `position_block`, `collider_bodies`, `collision_pairs` (os
// parâmetros), `pair_counts`, `collision_pair_list`, `collision_pair_exempt` (a tabela dos pares que não colidem),
// `time`.

const COLLISION_CLASS_POINT: u32 = 0u;
const COLLISION_CLASS_SEGMENT: u32 = 1u;
const COLLISION_CLASS_POLYHEDRA: u32 = 2u;
const COLLISION_CLASS_CONVEX: u32 = 3u;
const COLLISION_CLASSES: u32 = 4u;

// As contagens dos pares (`pair_counts`, palavras atômicas zeradas a cada procura): os pares de cada classe, os que
// não couberam e a maior margem de movimento do intervalo (os bits de um f32 positivo).
const COLLISION_PAIR_OVERFLOW: u32 = 4u;
const COLLISION_PAIR_MARGIN: u32 = 5u;

// Arestas de um casco, no máximo, para ele ser testado por eixos separadores: o custo desse teste cresce com o produto
// das arestas dos dois poliedros, e o do GJK com os vértices. Medido (500 cascos empilhados, spec 046, R6): com 30
// arestas os eixos separadores custam menos; com 120, quatro vezes mais.
const COLLISION_SAT_EDGES: u32 = 36u;

// A forma `k` é um poliedro de cantos vivos testado por eixos separadores (caixa, ou casco de poucas arestas, sem
// arredondamento)?
fn collision_shape_sharp(k: u32) -> bool {
    if (collision_shape_vec4(k, COLLISION_WORD_DIMS).w != 0.0) { return false; }
    let kind = collision_shape_word(k, COLLISION_WORD_TYPE);
    if (kind == COLLISION_SHAPE_BOX) { return true; }
    if (kind != COLLISION_SHAPE_CONVEX) { return false; }
    return collision_hulls[collision_shape_word(k, COLLISION_WORD_EXTRA) + 2u] <= COLLISION_SAT_EDGES;
}

// A classe do teste do par: pelo tipo e pelo arredondamento das duas formas.
fn collision_pair_class(a: u32, b: u32) -> u32 {
    let ka = collision_shape_word(a, COLLISION_WORD_TYPE);
    let kb = collision_shape_word(b, COLLISION_WORD_TYPE);
    if (ka == COLLISION_SHAPE_SPHERE || kb == COLLISION_SHAPE_SPHERE) { return COLLISION_CLASS_POINT; }
    if (ka == COLLISION_SHAPE_CAPSULE || kb == COLLISION_SHAPE_CAPSULE) { return COLLISION_CLASS_SEGMENT; }
    if (collision_shape_sharp(a) && collision_shape_sharp(b)) { return COLLISION_CLASS_POLYHEDRA; }
    return COLLISION_CLASS_CONVEX;
}

// A forma `k` é de um corpo que se move? Devolve o corpo (`NONE`: a forma não gera par por si).
fn collision_pair_body(k: u32) -> u32 {
    if (collision_shape_word(k, COLLISION_WORD_LEVEL) == NONE) { return NONE; }
    // Só o dinâmico gera par (o cinemático é sempre o lado B: o solve resolve o lado A).
    let owner = collision_moving_owner(k);
    if (owner == NONE || collider_bodies[owner].pos.w == 0.0) { return NONE; }
    return owner;
}

// O corpo dono da forma `k`, se ele se move (`NONE`: sem dono, ou dono fixo) — também nas formas fora da grade (o corpo
// de malha, uma superfície com dono: spec 046, T076).
fn collision_moving_owner(k: u32) -> u32 {
    let owner = collision_shape_owner(k);
    if (owner == NONE) { return NONE; }
    // Corpo fixo não gera contato; o cinemático (spec 045, T049: massa zero, com a marca no centro de massa) entra com a
    // velocidade dele (o lado A do par é sempre o dinâmico).
    if (collider_bodies[owner].pos.w == 0.0 && (u32(collider_bodies[owner].com.w) & 2u) == 0u) { return NONE; }
    return owner;
}

// A margem do movimento do corpo `owner` neste intervalo, para uma forma de caixa `[lo, hi]`.
fn collision_pair_margin(owner: u32, lo: vec3f, hi: vec3f) -> f32 {
    let body = collider_bodies[owner];
    let radius = 0.5 * length(hi - lo);
    let speed = length(body.vel.xyz) + length(body.omega.xyz) * radius;
    return collision_pairs.margin_scale * speed * time_substep_dt(collision_pairs.substeps) + collision_pairs.skin;
}

// A margem do movimento da forma `k` neste intervalo (0 na forma de corpo que não se move).
fn collision_pair_margin_of(k: u32) -> f32 {
    if (collision_shape_word(k, COLLISION_WORD_LEVEL) == NONE) { return 0.0; }
    let body = collision_moving_owner(k);
    if (body == NONE) { return 0.0; }
    return collision_pair_margin(body, collision_shape_vec(k, COLLISION_WORD_MIN),
        collision_shape_vec(k, COLLISION_WORD_MAX));
}

// A menor meia medida da forma `k` (a espessura que um corpo rápido pode atravessar num passo): a caixa e o casco, a
// menor meia medida (o casco, a da caixa dele) mais o arredondamento; a esfera, o raio; a cápsula, o raio; o cilindro e
// o cone, a menor entre a meia altura e o raio, mais o arredondamento. O plano e a superfície não têm (sem limite).
fn collision_shape_size(k: u32) -> f32 {
    let kind = collision_shape_word(k, COLLISION_WORD_TYPE);
    let dims = collision_shape_vec4(k, COLLISION_WORD_DIMS);
    if (kind == COLLISION_SHAPE_PLANE || kind == COLLISION_SHAPE_SURFACE) { return 3.0e38; }
    if (kind == COLLISION_SHAPE_SPHERE) { return dims.x; }
    if (kind == COLLISION_SHAPE_CAPSULE) { return dims.y; }
    if (kind == COLLISION_SHAPE_CYLINDER || kind == COLLISION_SHAPE_CONE) { return min(dims.x, dims.y) + dims.w; }
    if (kind == COLLISION_SHAPE_CONVEX) {
        let half = 0.5 * (collision_shape_vec(k, COLLISION_WORD_MAX) - collision_shape_vec(k, COLLISION_WORD_MIN));
        return min(min(half.x, half.y), half.z);
    }
    return min(min(dims.x, dims.y), dims.z) + dims.w;
}

// O alcance do contato preditivo do par (spec 046, R9): a margem do movimento, até a menor medida das duas formas — o
// corpo que anda mais que isso no passo é rápido e vai pelo tempo de impacto (`rb_toi.wgsl`). Sem o teto, um contato
// achado longe na pose do começo do passo segura um corpo rápido que só passaria perto (o contato fantasma).
fn collision_pair_reach(a: u32, b: u32, margin: f32) -> f32 {
    return min(margin, max(collision_pairs.skin, min(collision_shape_size(a), collision_shape_size(b))));
}

// A caixa da forma `x`, alargada de `margin`, toca a da forma `y`? No referencial do bloco de `x`.
fn collision_pair_touch(x: u32, margin: f32, y: u32) -> bool {
    let block = collision_shape_block(x);
    let lo = collision_shape_vec(x, COLLISION_WORD_MIN) - vec3f(margin);
    let hi = collision_shape_vec(x, COLLISION_WORD_MAX) + vec3f(margin);
    let other = collision_shape_block(y);
    let y_lo = relative_point(other, collision_shape_vec(y, COLLISION_WORD_MIN), block, vec3f(0.0));
    let y_hi = relative_point(other, collision_shape_vec(y, COLLISION_WORD_MAX), block, vec3f(0.0));
    return all(hi >= y_lo) && all(lo <= y_hi);
}

// Grava o par (a, b) na lista da classe dele.
fn collision_pair_emit(a: u32, b: u32) {
    let group = collision_pair_class(a, b);
    let k = atomicAdd(&pair_counts[group], 1u);
    if (k >= collision_pairs.pair_capacity) {
        atomicAdd(&pair_counts[COLLISION_PAIR_OVERFLOW], 1u);
        return;
    }
    collision_pair_list[group * collision_pairs.pair_capacity + k] = CollisionPair(a, b);
}

// As formas `x` e `y` (de caixa finita, distintas), achadas por uma estrutura da fase larga: decide se formam par e o
// grava. A decisão é a mesma em qualquer estrutura (a conta do toque é feita da forma de menor índice para a outra);
// cada estrutura chama uma vez por par.
fn collision_pair_try(x: u32, y: u32) {
    let lo = min(x, y);
    let hi = max(x, y);
    if (lo == hi) { return; }
    if (collision_shape_word(lo, COLLISION_WORD_LEVEL) == NONE || collision_shape_word(hi, COLLISION_WORD_LEVEL) == NONE) {
        return;
    }
    let body_lo = collision_pair_body(lo);
    let body_hi = collision_pair_body(hi);
    if (body_lo == NONE && body_hi == NONE) { return; }
    // Formas do mesmo corpo (as filhas de uma composição) não colidem entre si.
    let owner = collision_shape_owner(lo);
    let other = collision_shape_owner(hi);
    if (owner != NONE && owner == other) { return; }
    // Nem as de corpos ligados por junta.
    if (owner != NONE && other != NONE && collision_pair_exempt_has(owner, other)) { return; }
    if (!collision_pair_admits(lo, hi)) { return; }
    if (!collision_pair_touch(lo, collision_pair_margin_of(lo) + collision_pair_margin_of(hi), hi)) { return; }
    // A é de um corpo que se move; com os dois se movendo, a de menor índice.
    if (body_lo != NONE) {
        collision_pair_emit(lo, hi);
    } else {
        collision_pair_emit(hi, lo);
    }
}

// As formas `x` e `y` colidem pelo filtro (spec 046, R16): a camada de cada uma cruza a máscara da outra. A fase larga
// e as fases estreitas que não passam por ela (o plano, a superfície, a malha) usam o mesmo.
fn collision_pair_admits(x: u32, y: u32) -> bool {
    return (collision_shape_word(x, COLLISION_WORD_LAYER) & collision_shape_word(y, COLLISION_WORD_MASK)) != 0u
        && (collision_shape_word(y, COLLISION_WORD_LAYER) & collision_shape_word(x, COLLISION_WORD_MASK)) != 0u;
}

// Os corpos `x` e `y` estão na tabela dos pares que não colidem (os ligados por junta)?
fn collision_pair_exempt_has(x: u32, y: u32) -> bool {
    let entries = arrayLength(&collision_pair_exempt_read) / 2u;
    let lo = min(x, y);
    let hi = max(x, y);
    let home = collision_pair_exempt_home(lo, hi, entries);
    for (var p = 0u; p < COLLISION_EXEMPT_PROBES; p++) {
        let at = 2u * ((home + p) & (entries - 1u));
        let held = collision_pair_exempt_read[at];
        if (held == 0u) { return false; }
        if (held == lo + 1u && collision_pair_exempt_read[at + 1u] == hi + 1u) { return true; }
    }
    return false;
}

// O referencial das estruturas que guardam coordenadas em f32 (a varredura, a árvore): o bloco da primeira forma de
// caixa finita — perto das formas, a qualquer distância da origem.
fn collision_pair_frame() -> vec3i {
    let first = min(collision_head(COLLISION_HEAD_HEAD_END), collision_head(COLLISION_HEAD_COUNT) - 1u);
    return collision_shape_block(first);
}
