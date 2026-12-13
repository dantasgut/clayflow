// Uma forma da tabela no mundo (spec 046, R6), para a fase estreita entre formas: o tipo, as medidas, o casco e a pose
// no referencial de um bloco dado (o do corpo A do par: as posições das outras formas chegam a ele pela diferença
// exata, spec 044), com a distância com sinal e a função de suporte no mundo. A referência em 64 bits é
// `physics/reference/pairs.ts` (`worldDistance`, `worldSupport`).
// Requer: `collision_index_read`, `collision_shapes`, `collision_hull`, `position_block`, `wide_int`, `quat`,
// `collider_bodies`.

struct CollisionWorldShape {
    kind: u32,
    hull: u32,
    dims: vec4f,
    // O centro da forma e a rotação dela no referencial do bloco de quem pediu.
    pos: vec3f,
    rot: vec4f,
    // O corpo dono (`NONE`: parada) e o centro dele no mesmo referencial (para a velocidade do ponto de contato).
    body: u32,
    body_pos: vec3f,
}

// A forma `k` da tabela no referencial do bloco `frame`, com o corpo dono na pose predita do passo.
fn collision_world_shape(k: u32, frame: vec3i) -> CollisionWorldShape {
    var s: CollisionWorldShape;
    s.kind = collision_shape_word(k, COLLISION_WORD_TYPE);
    s.hull = collision_shape_word(k, COLLISION_WORD_EXTRA);
    s.dims = collision_shape_vec4(k, COLLISION_WORD_DIMS);
    s.body = collision_shape_owner(k);
    let center = collision_shape_vec(k, COLLISION_WORD_CENTER);
    let own = collision_shape_vec4(k, COLLISION_WORD_ROTATION);
    if (s.body == NONE) {
        s.body_pos = relative_point(collision_shape_block(k), center, frame, vec3f(0.0));
        s.pos = s.body_pos;
        s.rot = own;
        return s;
    }
    let body = collider_bodies[s.body];
    s.body_pos = relative_point(body.block.xyz, body.pos_pred.xyz, frame, vec3f(0.0));
    s.pos = s.body_pos + quat_rotate_vec(body.rot_pred, center);
    s.rot = quat_mul(body.rot_pred, own);
    return s;
}

// A distância com sinal do ponto `p` à forma e a direção unitária para fora, no mundo.
fn collision_world_distance(s: CollisionWorldShape, p: vec3f) -> ColliderHit {
    let local = quat_rotate_vec_inv(s.rot, p - s.pos);
    var hit: ColliderHit;
    if (s.kind == COLLISION_SHAPE_CONVEX) {
        hit = collision_hull_distance(s.hull, s.dims.w, local);
    } else {
        hit = shape_distance(s.kind, s.dims, local);
    }
    return ColliderHit(hit.dist, normalize(quat_rotate_vec(s.rot, hit.normal)));
}

// O ponto da forma mais distante na direção `dir` (não nula), no mundo.
fn collision_world_support(s: CollisionWorldShape, dir: vec3f) -> vec3f {
    let local = quat_rotate_vec_inv(s.rot, dir);
    var point: vec3f;
    if (s.kind == COLLISION_SHAPE_CONVEX) {
        point = collision_hull_support(s.hull, s.dims.w, local);
    } else {
        point = shape_support(s.kind, s.dims, local);
    }
    return s.pos + quat_rotate_vec(s.rot, point);
}

// A velocidade do ponto `p` da forma: a do corpo dono (linear mais a de rotação); zero na parada.
fn collision_world_velocity(s: CollisionWorldShape, p: vec3f) -> vec3f {
    if (s.body == NONE) { return vec3f(0.0); }
    return collider_bodies[s.body].vel.xyz + cross(collider_bodies[s.body].omega.xyz, p - s.body_pos);
}

// Dois eixos unitários perpendiculares a `n` (unitário): os das direções vizinhas da normal de um contato.
fn collision_tangents(n: vec3f) -> array<vec3f, 2> {
    let helper = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(n.x) < 0.57);
    let t1 = normalize(cross(n, helper));
    return array<vec3f, 2>(t1, cross(n, t1));
}

// O ângulo (tangente) das direções vizinhas da normal de que saem os pontos de um contato.
const COLLISION_MANIFOLD_TILT: f32 = 0.1;
// A fração da maior medida das formas abaixo da qual dois pontos de um contato contam como o mesmo: acima do erro do
// ponto que o EPA devolve numa forma curva, para o ponto mais fundo não repetir o da borda ao lado.
const COLLISION_MANIFOLD_DISTINCT: f32 = 1.0e-2;

// A direção vizinha `k` (0 a 3) em volta de zero: a soma dos dois eixos com os sinais dos dois bits de `k`.
fn collision_tilt(t: array<vec3f, 2>, k: u32) -> vec3f {
    return t[0] * select(-COLLISION_MANIFOLD_TILT, COLLISION_MANIFOLD_TILT, (k & 1u) != 0u)
        + t[1] * select(-COLLISION_MANIFOLD_TILT, COLLISION_MANIFOLD_TILT, (k & 2u) != 0u);
}

// O deslocamento do plano `dot(p, n) = offset` (no mundo) no referencial do bloco `block` (spec 044): `offset − n ·
// (bloco · S)`, pela conta inteira exata. No bloco 0, o próprio deslocamento.
fn collision_plane_offset(offset: f32, n: vec3f, block: vec3i) -> f32 {
    if (all(block == vec3i(0))) { return offset; }
    var s = wi_neg(wi_fixed(offset, WI_FRAC));
    for (var a = 0u; a < 3u; a++) {
        s = wi_add(s, wi_mul_f32(wi_position(block[a], 0.0), n[a]));
    }
    return -wi_to_f32(s);
}
