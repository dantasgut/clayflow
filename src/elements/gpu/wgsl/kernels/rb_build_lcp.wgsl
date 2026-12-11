// A montagem do solver rígido (spec 004, R19; spec 046, R7): por contato da fase estreita (`collision_contacts`: só
// geometria), a linha do solve no mesmo índice — os dois corpos, a folga efetiva, a restituição do par, o peso do
// contato no par, os impulsos do subpasso anterior (partida a quente) — e as diagonais de Delassus com o viés.
// Contador da lista compactada: [0] = contatos reservados na fase estreita.
// Contatos por corpo neste substep: o solve Jacobi vê cada corpo com massa m/nᵢ (divisão de massa).

// Restituição combinada do par (padrão Bullet/Box2D).
fn rb_combine_restitution(a: f32, b: f32) -> f32 {
    return max(a, b);
}

// Impulsos do contato (par, feição) gravados pelo solver no substep anterior (a região da paridade anterior da
// tabela — partida a quente); zero se ausentes.
fn rb_warm_start_of(pair: u32, feature: u32) -> vec3f {
    let capacity = rb_params.warm_capacity;
    if (capacity == 0u) { return vec3f(0.0); }
    let region = rb_warm_region(rb_contact_stamp() + 1u, capacity);
    let key  = rb_warm_key(pair, feature);
    let home = rb_warm_home(key, capacity);
    for (var p = 0u; p < RB_WARM_PROBES; p++) {
        let s = region + ((home + p) & (capacity - 1u));
        let k = atomicLoad(&warm_table[s].key);
        if (k == 0u) { break; }
        if (k == key) {
            return vec3f(warm_table[s].lambda_n, warm_table[s].lambda_tx, warm_table[s].lambda_ty);
        }
    }
    return vec3f(0.0);
}

@compute @workgroup_size(WORKGROUP_SIZE, 1, 1)
fn rb_build_lcp(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let ci = gid.x;
    // Só os contatos ativos da lista compactada deste substep.
    if (ci >= min(contact_counter[0], rb_params.max_contacts)) { return; }

    // A linha do solve deste contato: os corpos, a restituição do par, o peso (o par corrige uma vez) e a partida a
    // quente.
    let contact  = collision_contacts[ci];
    let rb_i     = contact.body_a;
    let rb_j     = contact.body_b;
    let warm     = rb_warm_start_of(contact.key, contact.feature);
    var restitution = bodies[rb_i].mat_props.x;
    if (rb_j != NONE && rb_j < rb_params.body_count) {
        restitution = rb_combine_restitution(restitution, bodies[rb_j].mat_props.x);
    }
    contacts[ci].rb_idx      = rb_i;
    contacts[ci].rb_idx_b    = rb_j;
    contacts[ci].lambda_n    = warm.x;
    contacts[ci].lambda_tx   = warm.y;
    contacts[ci].lambda_ty   = warm.z;
    contacts[ci].restitution = restitution;
    contacts[ci].weight      = 1.0 / f32(max(contact.count, 1u));
    contacts[ci].rolling     = vec3f(0.0);

    let split_a  = f32(max(body_split[rb_i], 1u));
    let inv_mass = bodies[rb_i].pos.w * split_a;
    let I_inv    = bodies[rb_i].I_inv.xyz * split_a;
    let frame_a  = rigid_inertia_frame(bodies[rb_i].rot_pred, bodies[rb_i].inertia_axes.xyz);

    // Vetor CM_i → ponto de contato (world frame)
    let ra = contact.point - bodies[rb_i].pos_pred.xyz;

    let n   = contact.normal;

    // ── Diagonais de Delassus (massas divididas pelos contatos de cada corpo) ─────────────
    // Contribuição do corpo A (sempre presente).
    let t1 = tangent_orthogonal(n);
    let t2 = cross(n, t1);
    var diag_n  = inv_mass + rigid_inertia_response(frame_a, I_inv, cross(ra, n));
    var diag_t1 = inv_mass + rigid_inertia_response(frame_a, I_inv, cross(ra, t1));
    var diag_t2 = inv_mass + rigid_inertia_response(frame_a, I_inv, cross(ra, t2));

    // ── Velocidade relativa na normal ──────────────────────────────────────
    let v_cp_a  = contact_point_velocity(bodies[rb_i].vel.xyz, bodies[rb_i].omega.xyz, ra);
    var v_rel_n = dot(v_cp_a, n);

    // Contribuição do corpo B (apenas para contatos corpo-a-corpo).
    // body_b == NONE → collider estático (massa infinita, contribuição zero).
    if (rb_j != NONE && rb_j < rb_params.body_count) {
        let split_b    = f32(max(body_split[rb_j], 1u));
        let inv_mass_b = bodies[rb_j].pos.w * split_b;
        let I_inv_b    = bodies[rb_j].I_inv.xyz * split_b;
        let frame_b    = rigid_inertia_frame(bodies[rb_j].rot_pred, bodies[rb_j].inertia_axes.xyz);
        // O contato está no bloco do corpo A (spec 044): o centro de B levado a ele pela diferença exata.
        let rb         = contact.point
            - relative_point(bodies[rb_j].block.xyz, bodies[rb_j].pos_pred.xyz, bodies[rb_i].block.xyz, vec3f(0.0));
        diag_n  += inv_mass_b + rigid_inertia_response(frame_b, I_inv_b, cross(rb, n));
        diag_t1 += inv_mass_b + rigid_inertia_response(frame_b, I_inv_b, cross(rb, t1));
        diag_t2 += inv_mass_b + rigid_inertia_response(frame_b, I_inv_b, cross(rb, t2));
        // Velocidade relativa: v_A - v_B ao longo da normal (bias e restituição corretos).
        let v_cp_b = contact_point_velocity(bodies[rb_j].vel.xyz, bodies[rb_j].omega.xyz, rb);
        v_rel_n   -= dot(v_cp_b, n);
    }

    contacts[ci].diagonal_n  = diag_n;
    contacts[ci].diagonal_t1 = diag_t1;
    contacts[ci].diagonal_t2 = diag_t2;

    // A folga efetiva: a real com penetração; sem ela (o contato previsto), a do fim do substep (a real mais a
    // velocidade relativa na normal vezes a duração dele; `gravity.w` = dt do substep).
    let real_gap = -contact.depth;
    let gap = select(real_gap, real_gap + v_rel_n * rb_params.gravity.w, real_gap >= 0.0);
    contacts[ci].gap = gap;

    // ── Bias b[i] ─────────────────────────────────────────────────────────
    b_vec[ci] = lcp_bias(gap, v_rel_n, restitution, rb_params);
}
