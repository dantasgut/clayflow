// Os pares candidatos pela varredura e poda num eixo (spec 046, R4; `collision_pair.wgsl`).
// Requer: `collision_pair`, `collision_sweep_keys`, `collision_sweep_values`.

// ── Varredura e poda num eixo (R4) ───────────────────────────────────────────────────────────────────────────────
// As formas de caixa finita ordenadas pelo canto mínimo no eixo `collision_pairs.axis` (uma vez por passo: a chave, a
// ordenação). A cada subpasso, cada forma percorre as seguintes na ordem enquanto o mínimo delas não passa do máximo
// dela mais a maior margem de movimento do subpasso (`pair_counts.margin`, de `collision_pairs_margin_main`): um par de
// caixas que se tocam com a margem de qualquer das duas é visto pela que vem antes, e ela emite os dois sentidos.

// Formas à frente que uma forma percorre, no máximo (o que passa conta como estouro).
const COLLISION_SWEEP_BUDGET: u32 = 1024u;

// A coordenada no eixo da varredura do ponto `(block, local)`, no referencial da primeira forma de caixa finita.
fn collision_sweep_coord(local: vec3f, block: vec3i) -> f32 {
    let first = min(collision_head(COLLISION_HEAD_HEAD_END), collision_head(COLLISION_HEAD_COUNT) - 1u);
    return relative_point(block, local, collision_shape_block(first), vec3f(0.0))[collision_pairs.axis];
}

// A chave de 24 bits de uma coordenada: a mesma ordem do f32 (os bits do float com o sinal trocado), sem os 8 bits
// baixos. Coordenadas próximas podem empatar: a ordem não estrita basta à varredura.
fn collision_sweep_key(x: f32) -> u32 {
    let bits = bitcast<u32>(x);
    return select(bits ^ 0x80000000u, ~bits, (bits & 0x80000000u) != 0u) >> 8u;
}

// A chave de cada forma (o canto mínimo; as sem caixa finita vão para o fim) e o índice dela, para a ordenação.
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_sweep_keys_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    collision_sweep_values[k] = k;
    if (collision_shape_word(k, COLLISION_WORD_LEVEL) == NONE) {
        collision_sweep_keys[k] = 0x00ffffffu;
        return;
    }
    collision_sweep_keys[k] = collision_sweep_key(
        collision_sweep_coord(collision_shape_vec(k, COLLISION_WORD_MIN), collision_shape_block(k)));
}

// A maior margem de movimento do subpasso entre as formas dos corpos que se movem (os bits de um f32 positivo seguem a
// ordem dos valores).
@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_pairs_margin_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let a = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (a >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    let body = collision_pair_body(a);
    if (body == NONE) { return; }
    atomicMax(&pair_counts.margin, bitcast<u32>(collision_pair_margin_of(a, body)));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_pairs_sweep_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let count = collision_head(COLLISION_HEAD_COUNT);
    if (i >= count) { return; }
    let a = collision_sweep_values[i];
    if (collision_shape_word(a, COLLISION_WORD_LEVEL) == NONE) { return; }
    let body_a = collision_pair_body(a);
    var margin_a = 0.0;
    if (body_a != NONE) { margin_a = collision_pair_margin_of(a, body_a); }
    let reach = bitcast<f32>(atomicLoad(&pair_counts.margin));
    let bound = collision_sweep_key(collision_sweep_coord(
        collision_shape_vec(a, COLLISION_WORD_MAX) + vec3f(reach), collision_shape_block(a)));
    var budget = COLLISION_SWEEP_BUDGET;
    for (var j = i + 1u; j < count; j++) {
        if (collision_sweep_keys[j] > bound) { break; }
        if (budget == 0u) {
            atomicAdd(&pair_counts.overflow, 1u);
            break;
        }
        budget -= 1u;
        let b = collision_sweep_values[j];
        if (body_a != NONE && collision_pair_allowed(a, body_a, b) && collision_pair_touch(a, margin_a, b)) {
            collision_pair_emit(body_a, b);
        }
        let body_b = collision_pair_body(b);
        if (body_b != NONE && collision_pair_allowed(b, body_b, a)
            && collision_pair_touch(b, collision_pair_margin_of(b, body_b), a)) {
            collision_pair_emit(body_b, a);
        }
    }
}
