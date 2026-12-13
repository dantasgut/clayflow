// O tempo de impacto do corpo rígido rápido (spec 046, R9; T066). O corpo é rápido quando o ponto mais afastado de uma
// forma dele anda no passo mais que a menor medida dela: o contato preditivo do começo do passo só alcança essa medida
// (`collision_pair_reach`), e o resto do caminho é conferido aqui, no fim do passo, por avanço conservador — a
// distância entre as duas formas, dividida pelo quanto um ponto delas anda no passo, é a fração do passo que elas
// andam sem se tocar. Achado o toque, o corpo rápido marca o tempo (`rb_toi`, o maior de 1 − t) e o fechamento corta o
// passo dele ali (`rb_lcp_commit`): no passo seguinte o contato está ao alcance e o solve o resolve.
//
// O caminho de cada forma no passo: o centro do corpo em linha reta da pose do começo (`pos_pred`) à do fim (`pos`), e
// a rotação pelo giro do fim do passo a partir da do começo (`rot_pred`) — o mesmo caminho que o fechamento usa para
// cortar. Contra outra forma, pelo GJK; contra o plano, pelo ponto de apoio; contra a superfície, pelos pontos de
// amostra da forma (`collision_samples.wgsl`).
// Requer: `collision_narrow`, `gjk`, `quat`, `rb_toi`; o das superfícies, `collision_samples`, `collider_set`.

// Avanços, no máximo, por par.
const RB_TOI_STEPS: u32 = 24u;
// A distância em que o avanço para, em frações da menor medida das duas formas (o contato preditivo do passo seguinte
// a alcança).
const RB_TOI_STOP: f32 = 0.1;

// O movimento de uma forma no passo: o centro do corpo no começo e o quanto andou, a rotação do começo e o giro do passo
// (vetor de rotação), e o maior braço do centro do corpo até a forma.
struct RbToiMotion {
    moves: bool,
    p0: vec3f,
    dp: vec3f,
    q0: vec4f,
    spin: vec3f,
    reach: f32,
}

// A duração do passo (os pares são procurados uma vez por passo: um subpasso nos parâmetros dos pares).
fn rb_toi_dt() -> f32 {
    return time_substep_dt(collision_pairs.substeps);
}

// O movimento da forma `k` no passo, no referencial do bloco `frame`.
fn rb_toi_motion(k: u32, frame: vec3i) -> RbToiMotion {
    var m: RbToiMotion;
    m.moves = false;
    m.p0 = vec3f(0.0);
    m.dp = vec3f(0.0);
    m.q0 = vec4f(0.0, 0.0, 0.0, 1.0);
    m.spin = vec3f(0.0);
    m.reach = 0.0;
    let owner = collision_shape_owner(k);
    if (owner == NONE) { return m; }
    let body = collider_bodies[owner];
    if (body.pos.w == 0.0 || body.vel.w > 0.5) { return m; }
    m.moves = true;
    m.p0 = relative_point(body.block.xyz, body.pos_pred.xyz, frame, vec3f(0.0));
    m.dp = body.step_shift.xyz;
    m.q0 = body.rot_pred;
    m.spin = body.omega.xyz * rb_toi_dt();
    // O braço: do centro do corpo ao centro da caixa da forma, mais a meia diagonal dela.
    let lo = collision_shape_vec(k, COLLISION_WORD_MIN);
    let hi = collision_shape_vec(k, COLLISION_WORD_MAX);
    let box_center = relative_point(collision_shape_block(k), 0.5 * (lo + hi), frame, vec3f(0.0));
    m.reach = length(box_center - m.p0) + 0.5 * length(hi - lo);
    return m;
}

// A forma é rápida: o ponto mais afastado dela anda no passo mais que a menor medida dela.
fn rb_toi_fast(k: u32, m: RbToiMotion) -> bool {
    return m.moves && length(m.dp) + length(m.spin) * m.reach > collision_shape_size(k);
}

// A forma `k` na fração `t` do passo.
fn rb_toi_shape(k: u32, frame: vec3i, m: RbToiMotion, t: f32) -> CollisionWorldShape {
    var s = collision_world_shape(k, frame);
    if (!m.moves) { return s; }
    let rot = quat_mul(quat_from_rotation(m.spin * t), m.q0);
    s.body_pos = m.p0 + m.dp * t;
    s.pos = s.body_pos + quat_rotate_vec(rot, collision_shape_vec(k, COLLISION_WORD_CENTER));
    s.rot = quat_mul(rot, collision_shape_vec4(k, COLLISION_WORD_ROTATION));
    return s;
}

// O tempo de impacto marcado no corpo da forma `k`, se ela é rápida (o maior 1 − t de todos os pares dele).
fn rb_toi_mark(k: u32, m: RbToiMotion, t: f32) {
    if (!rb_toi_fast(k, m)) { return; }
    atomicMax(&rb_toi[collision_shape_owner(k)], bitcast<u32>(clamp(1.0 - t, 0.0, 1.0)));
}

// A distância entre duas formas (negativa: se cobrem), pelo GJK sobre os núcleos, com os arredondamentos.
fn rb_toi_gap(a: CollisionWorldShape, b: CollisionWorldShape) -> f32 {
    var core_a = a;
    var core_b = b;
    core_a.dims.w = 0.0;
    core_b.dims.w = 0.0;
    let g = gjk_distance(core_a, core_b);
    if (g.overlap) { return -1.0; }
    return g.distance - a.dims.w - b.dims.w;
}

// O par `index` da lista da classe `group`: o avanço conservador entre as duas formas, se alguma é rápida.
fn rb_toi_pair(group: u32, index: u32) {
    let pair = collision_narrow_pair(group, index);
    if (!pair.valid) { return; }
    let frame = collider_bodies[collision_shape_owner(pair.ia)].block.xyz;
    let ma = rb_toi_motion(pair.ia, frame);
    let mb = rb_toi_motion(pair.ib, frame);
    if (!rb_toi_fast(pair.ia, ma) && !rb_toi_fast(pair.ib, mb)) { return; }
    let stop = RB_TOI_STOP * min(collision_shape_size(pair.ia), collision_shape_size(pair.ib));
    let bound = length(ma.dp - mb.dp) + length(ma.spin) * ma.reach + length(mb.spin) * mb.reach;
    if (bound < 1e-12) { return; }
    var t = 0.0;
    for (var k = 0u; k < RB_TOI_STEPS; k++) {
        let d = rb_toi_gap(rb_toi_shape(pair.ia, frame, ma, t), rb_toi_shape(pair.ib, frame, mb, t));
        if (d <= stop) {
            // Já ao alcance no começo do passo: o contato do solve cuida.
            if (k == 0u) { return; }
            break;
        }
        t += d / bound;
        if (t >= 1.0) { return; }
    }
    // O toque (ou o orçamento acabou: o ponto alcançado nunca cruzou nada).
    rb_toi_mark(pair.ia, ma, t);
    rb_toi_mark(pair.ib, mb, t);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_toi_point_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    rb_toi_pair(COLLISION_CLASS_POINT, gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_toi_segment_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    rb_toi_pair(COLLISION_CLASS_SEGMENT, gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_toi_polyhedra_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    rb_toi_pair(COLLISION_CLASS_POLYHEDRA, gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_toi_convex_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    rb_toi_pair(COLLISION_CLASS_CONVEX, gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
}

// A forma rápida contra cada plano (uma invocação por forma e plano): a distância pelo ponto de apoio contra a normal.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_toi_plane_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let index = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let planes = collision_head(COLLISION_HEAD_HEAD_END);
    if (planes == 0u || index >= collision_head(COLLISION_HEAD_COUNT) * planes) { return; }
    let ia = index / planes;
    let ib = index % planes;
    if (collision_pair_body(ia) == NONE || !collision_pair_admits(ia, ib)) { return; }
    let frame = collider_bodies[collision_shape_owner(ia)].block.xyz;
    let m = rb_toi_motion(ia, frame);
    if (!rb_toi_fast(ia, m)) { return; }
    let plane = collision_shape_vec4(ib, COLLISION_WORD_DIMS);
    let n = normalize(plane.xyz);
    let offset = collision_plane_offset(plane.w, n, frame);
    let stop = RB_TOI_STOP * collision_shape_size(ia);
    let bound = length(m.dp) + length(m.spin) * m.reach;
    if (bound < 1e-12) { return; }
    var t = 0.0;
    for (var k = 0u; k < RB_TOI_STEPS; k++) {
        let d = dot(n, collision_world_support(rb_toi_shape(ia, frame, m, t), -n)) - offset;
        if (d <= stop) {
            if (k == 0u) { return; }
            break;
        }
        t += d / bound;
        if (t >= 1.0) { return; }
    }
    rb_toi_mark(ia, m, t);
}
