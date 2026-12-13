// As arestas dos pares em contato para a coloração (spec 046, R11; `GraphColorRounds`): uma aresta por contato da
// lista, no índice dele — a do primeiro contato do bloco de cada par liga o corpo A ao B (`NONE` se B não se move: o
// corpo parado não é vértice); as dos outros contatos do bloco não contam. As chaves da disputa são as do par (estáveis
// de uma execução para outra: a ordem da lista não é). E, depois da coloração, os contatos de sobra de cada corpo (a
// divisão de massa do Jacobi).
// Requer: `gc_rounds_layout`, `rb_color_layout`, `NONE`, `hash_address`, `rb_params`, `contact_counter`,
// `collision_contacts`, `bodies` (leitura), `rb_contact_edges`, `rb_contact_args`; e na contagem, `gcr_state_read`, `gcr_order_read`,
// `rb_body_overflow`.

fn rb_edges_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

// O corpo B do contato, se é um vértice (um corpo que se move); `NONE` se não.
fn rb_edges_other(ci: u32) -> u32 {
    let j = collision_contacts[ci].body_b;
    if (j == NONE || j >= rb_params.body_count) { return NONE; }
    if (bodies[j].pos.w == 0.0) { return NONE; }
    return j;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_contact_edges_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = rb_edges_index(gid3, nwg);
    if (ci >= min(contact_counter[0], rb_params.max_contacts)) { return; }
    let c = collision_contacts[ci];
    if (c.first != ci) {
        rb_contact_edges[ci] = vec4u(NONE, NONE, 0u, 0u);
        return;
    }
    // As duas chaves, de misturas diferentes das duas formas: dois pares de um corpo só empatariam com as duas iguais.
    let tiebreak = (hash_knuth(c.b ^ 0x5BD1E995u) ^ (c.a * 0x27D4EB2Du)) | 1u;
    rb_contact_edges[ci] = vec4u(c.body_a, rb_edges_other(ci), c.key | 1u, tiebreak);
}

// Os contatos de sobra de cada corpo: a soma dos contatos dos pares da cor de sobra em que ele está.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_spare_split_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = rb_edges_index(gid3, nwg);
    if (k >= gcr_state_read[RB_COLOR_OVERFLOW]) { return; }
    let first = gcr_order_read[gcr_state_read[2u * GC_SLOTS + RB_COLOR_OVERFLOW] + k];
    let count = collision_contacts[first].count;
    atomicAdd(&rb_body_overflow[collision_contacts[first].body_a], count);
    let j = rb_edges_other(first);
    if (j != NONE) { atomicAdd(&rb_body_overflow[j], count); }
}

// Os argumentos do despacho que percorre os contatos do passo (uma invocação, antes das arestas).
@compute @workgroup_size(1)
fn rb_contact_args_main() {
    let count = min(contact_counter[0], rb_params.max_contacts);
    let groups = (count + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
    rb_contact_args[0] = vec4u(min(groups, 65535u), select(1u, (groups + 65534u) / 65535u, groups > 65535u), 1u, 0u);
}
