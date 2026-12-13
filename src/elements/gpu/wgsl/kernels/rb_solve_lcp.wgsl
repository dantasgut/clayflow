// Spec 004 (R19); spec 046 (R10, R11) — o solve dos contatos do solver rígido, com a restrição de não penetração mole
// por subpasso (`lcp.wgsl`).
//
// A ordem por cores (`GraphColorRounds`, sobre as arestas de `rb_contact_edges.wgsl`): os pares em contato são coloridos de modo que dois da mesma cor nunca tocam o
// mesmo corpo; o solve roda cor a cor, e cada par resolve os contatos dele em sequência, lendo e escrevendo os corpos
// dele direto (Gauss-Seidel por cores).
//
// Os pares que não acharam cor (a cor de sobra) seguem por Jacobi com divisão de massa (Tonge, Benevolenski &
// Voroshilov, "Mass splitting for jitter-free parallel rigid body simulation", 2012): cada contato resolve sobre cópias
// dos corpos com massa m/nᵢ (nᵢ = contatos de sobra do corpo), e o impulso de cada um soma em Δv do corpo por atomics
// inteiros em ponto fixo; `rb_apply_body_delta_main` aplica e zera as somas.
//
// A separação de cada contato sai dos pontos presos aos dois corpos e da pose do momento (a posição anda a cada
// subpasso). Entradas:
// O atrito é do par, não do ponto (spec 046, R13): resolvido no centro dos pontos do contato, nas duas tangentes, mais
// a torção em volta da normal, com a soma dos impulsos normais do par como carga.
//   rb_warm_apply_main         — a cada subpasso: os impulsos acumulados (× warm_start_factor) de volta nos corpos
//   rb_solve_color_main        — os pares da cor da região (`rb_params.color`), com a correção de penetração
//   rb_relax_color_main        — os mesmos sem a correção (depois de a posição andar)
//   rb_solve_contacts_main     — os pares da cor de sobra, uma iteração de Jacobi, com a correção
//   rb_relax_contacts_main     — os mesmos sem a correção
//   rb_restitution_main        — ao fim do passo: a restituição, pela velocidade de aproximação de antes do solve
//   rb_apply_body_delta_main   — Δv/Δω acumulados → vel/omega de cada corpo
//   rb_warm_store_main         — ao fim do passo: grava os impulsos na região da tabela deste passo

fn contact_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

fn active_contacts() -> u32 {
    return min(contact_counter[0], rb_params.max_contacts);
}

// Fator de divisão de massa do corpo: os contatos dele na cor de sobra (≥ 1).
fn split_of(rb: u32) -> f32 {
    return f32(max(rb_body_overflow_read[rb], 1u));
}

// Soma P·inv_mass (Δv) e (r × P)·I_inv (Δω) no corpo — sinal já aplicado pelo chamador.
fn add_body_delta(rb: u32, dv_raw: vec3f, dw_raw: vec3f) {
    let dv = clamp(dv_raw, vec3f(-RB_FIXED_LIMIT), vec3f(RB_FIXED_LIMIT));
    let dw = clamp(dw_raw, vec3f(-RB_FIXED_LIMIT), vec3f(RB_FIXED_LIMIT));
    atomicAdd(&body_delta[rb].dv_x, fixed_from_f32(dv.x, RB_FIXED_SCALE));
    atomicAdd(&body_delta[rb].dv_y, fixed_from_f32(dv.y, RB_FIXED_SCALE));
    atomicAdd(&body_delta[rb].dv_z, fixed_from_f32(dv.z, RB_FIXED_SCALE));
    atomicAdd(&body_delta[rb].dw_x, fixed_from_f32(dw.x, RB_FIXED_SCALE));
    atomicAdd(&body_delta[rb].dw_y, fixed_from_f32(dw.y, RB_FIXED_SCALE));
    atomicAdd(&body_delta[rb].dw_z, fixed_from_f32(dw.z, RB_FIXED_SCALE));
}

// Os eixos principais de inércia do corpo no mundo, na pose do momento.
fn rb_inertia_frame(rb: u32) -> vec4f {
    return rigid_inertia_frame(bodies[rb].rot, bodies[rb].inertia_axes.xyz);
}

// O contato `ci` na pose do momento: os dois corpos (B = NONE se não é dinâmico), os braços do ponto em cada um e a
// separação na normal (negativa com penetração).
struct RbContactPose {
    i: u32,
    j: u32,
    r_a: vec3f,
    r_b: vec3f,
    separation: f32,
    // O quanto o ponto em A se afastou do ponto em B desde o começo do passo (no centro do contato, o deslizamento).
    drift: vec3f,
}

// O quanto o ponto de braço local `anchor` do corpo `rb` andou desde o começo do passo: o deslocamento do corpo
// (`step_shift`) mais o giro do braço (a rotação do começo fica em `rot_pred`).
fn rb_anchor_shift(rb: u32, anchor: vec3f, arm: vec3f) -> vec3f {
    return bodies[rb].step_shift.xyz + (arm - quat_rotate_vec(bodies[rb].rot_pred, anchor));
}

// A pose de um ponto preso aos dois corpos do contato `ci`: `anchor_a` no referencial de A; `anchor_b` no de B (a
// forma sem corpo não se move). A separação é a do começo do passo (`base`) mais o quanto os dois pontos se afastaram
// na normal desde então — pelos deslocamentos, não pela diferença das posições: longe do centro do bloco a posição em
// f32 tem dezenas de micrômetros de passo, e a separação dividida pela duração do subpasso viraria ruído de velocidade.
fn rb_anchor_pose(ci: u32, anchor_a: vec3f, anchor_b: vec3f, base: f32) -> RbContactPose {
    var out: RbContactPose;
    out.i = contacts[ci].rb_idx;
    let j = contacts[ci].rb_idx_b;
    out.r_a = quat_rotate_vec(bodies[out.i].rot, anchor_a);
    var apart = rb_anchor_shift(out.i, anchor_a, out.r_a);
    out.r_b = vec3f(0.0);
    out.j = NONE;
    if (j != NONE && j < rb_params.body_count) {
        out.r_b = quat_rotate_vec(bodies[j].rot, anchor_b);
        // O dinâmico e o cinemático (spec 045, T049: massa zero, a velocidade dele entra no contato).
        if (bodies[j].pos.w > 0.0 || (u32(bodies[j].com.w) & 2u) != 0u) {
            out.j = j;
            apart -= rb_anchor_shift(j, anchor_b, out.r_b);
        }
    }
    out.separation = base + dot(collision_contacts[ci].normal, apart);
    out.drift = apart;
    return out;
}

// O ponto do contato `ci`: a separação do começo do passo é a folga do registro.
fn rb_contact_pose(ci: u32) -> RbContactPose {
    return rb_anchor_pose(ci, contacts[ci].anchor_a, contacts[ci].anchor_b, -collision_contacts[ci].depth);
}

// O centro do contato do par cujo primeiro contato é `first` (onde o atrito do par é resolvido).
fn rb_patch_pose(first: u32) -> RbContactPose {
    return rb_anchor_pose(first, contacts[first].patch_a, contacts[first].patch_b, 0.0);
}

// As velocidades e as massas inversas dos dois corpos de um par durante o solve dele (B zerado se não é dinâmico).
struct RbPairState {
    m_a: f32,
    I_a: vec3f,
    f_a: vec4f,
    v_a: vec3f,
    w_a: vec3f,
    m_b: f32,
    I_b: vec3f,
    f_b: vec4f,
    v_b: vec3f,
    w_b: vec3f,
}

// O estado dos corpos do contato de pose `c`, com as massas inversas vezes `split` de cada um (1 na ordem por cores).
fn rb_pair_state(c: RbContactPose, split_a: f32, split_b: f32) -> RbPairState {
    var s: RbPairState;
    s.m_a = bodies[c.i].pos.w * split_a;
    s.I_a = bodies[c.i].I_inv.xyz * split_a;
    s.f_a = rb_inertia_frame(c.i);
    s.v_a = bodies[c.i].vel.xyz;
    s.w_a = bodies[c.i].omega.xyz;
    s.m_b = 0.0;
    s.I_b = vec3f(0.0);
    s.f_b = vec4f(0.0, 0.0, 0.0, 1.0);
    s.v_b = vec3f(0.0);
    s.w_b = vec3f(0.0);
    if (c.j != NONE) {
        s.m_b = bodies[c.j].pos.w * split_b;
        s.I_b = bodies[c.j].I_inv.xyz * split_b;
        s.f_b = rb_inertia_frame(c.j);
        s.v_b = bodies[c.j].vel.xyz;
        s.w_b = bodies[c.j].omega.xyz;
    }
    return s;
}

// O impulso linear `p` no ponto de pose `c` e o angular puro `l`, nas velocidades do estado (A recebe +, B recebe −).
fn rb_pair_push(s: ptr<function, RbPairState>, c: RbContactPose, p: vec3f, l: vec3f) {
    (*s).v_a += p * (*s).m_a;
    (*s).w_a += rigid_inertia_apply((*s).f_a, (*s).I_a, cross(c.r_a, p) + l);
    (*s).v_b -= p * (*s).m_b;
    (*s).w_b -= rigid_inertia_apply((*s).f_b, (*s).I_b, cross(c.r_b, p) + l);
}

// A massa efetiva do par na direção `dir` no ponto de pose `c`, com os braços e a inércia do momento: o impulso e a
// massa usam a mesma linearização (com a massa da montagem e os braços girados, o corpo que gira muito no passo vê uma
// massa muito maior que a dele e o impulso diverge).
fn rb_pair_mass(s: ptr<function, RbPairState>, c: RbContactPose, dir: vec3f) -> f32 {
    let k = (*s).m_a + (*s).m_b
        + rigid_inertia_response((*s).f_a, (*s).I_a, cross(c.r_a, dir))
        + rigid_inertia_response((*s).f_b, (*s).I_b, cross(c.r_b, dir));
    return 1.0 / max(k, 1e-10);
}

// A velocidade relativa no ponto de pose `c` (A menos B).
fn rb_pair_velocity(s: ptr<function, RbPairState>, c: RbContactPose) -> vec3f {
    return contact_point_velocity((*s).v_a, (*s).w_a, c.r_a) - contact_point_velocity((*s).v_b, (*s).w_b, c.r_b);
}

// O impulso linear e o angular puro de uma iteração.
struct RbImpulse {
    p: vec3f,
    l: vec3f,
}

// Uma iteração da normal do contato `ci` (de pose `c`) sobre o estado `s`: a restrição mole (projeção de Signorini),
// com ou sem a correção de penetração. Devolve o impulso aplicado.
fn rb_solve_normal(ci: u32, c: RbContactPose, s: ptr<function, RbPairState>, biased: bool) -> vec3f {
    let n = collision_contacts[ci].normal;
    let step = lcp_normal_step(
        c.separation, dot(rb_pair_velocity(s, c), n), rb_pair_mass(s, c, n), contacts[ci].lambda_n, biased, rb_params,
    );
    contacts[ci].lambda_n = step.y;
    contacts[ci].peak = max(contacts[ci].peak, step.y);
    let p = n * step.x;
    rb_pair_push(s, c, p, vec3f(0.0));
    return p;
}

// Uma iteração do atrito do par de primeiro contato `first`, no centro do contato (de pose `c`), com o impulso normal
// do par `load`: as duas tangentes no cone de Coulomb (estático e dinâmico), a torção em volta da normal (o cone com o
// braço do raio do contato) e a resistência ao rolamento. A âncora: os dois pontos do centro estão presos aos corpos
// desde o começo do passo; com a correção (`biased`), o deslizamento tangencial acumulado entre eles volta pela mesma
// mola do contato — enquanto o contato prende, o ponto não anda aos poucos. Devolve o impulso aplicado.
fn rb_solve_friction(
    first: u32, c: RbContactPose, s: ptr<function, RbPairState>, load: f32, biased: bool,
) -> RbImpulse {
    var total: RbImpulse;
    total.p = vec3f(0.0);
    total.l = vec3f(0.0);
    let n = collision_contacts[first].normal;
    let mu = contacts[first].friction;
    if (mu > 0.0) {
        let t1 = tangent_orthogonal(n);
        let t2 = cross(n, t1);
        let old = contacts[first].lambda_t;
        let twist_response = rigid_inertia_response((*s).f_a, (*s).I_a, n)
            + rigid_inertia_response((*s).f_b, (*s).I_b, n);
        let mass = vec3f(rb_pair_mass(s, c, t1), rb_pair_mass(s, c, t2), 1.0 / max(twist_response, 1e-10));
        var v_rel = rb_pair_velocity(s, c);
        if (biased) {
            let h = rb_params.gravity.w;
            let soft = lcp_softness(min(rb_params.contact_hertz, 0.25 / h), rb_params.contact_damping, h);
            v_rel += soft.x * (c.drift - n * dot(c.drift, n));
        }
        let tangent = lcp_friction_step(
            vec2f(dot(v_rel, t1), dot(v_rel, t2)), mass.xy, old.xy, load, contacts[first].static_friction, mu,
        );
        let p_t = t1 * tangent.x + t2 * tangent.y;
        rb_pair_push(s, c, p_t, vec3f(0.0));
        total.p += p_t;
        // A torção: a rotação relativa em volta da normal, até μ · raio · carga.
        let reach = mu * contacts[first].patch_radius * load;
        let twist = clamp(old.z - mass.z * dot((*s).w_a - (*s).w_b, n), -reach, reach);
        let l_t = n * (twist - old.z);
        rb_pair_push(s, c, vec3f(0.0), l_t);
        total.l += l_t;
        contacts[first].lambda_t = vec3f(tangent.zw, twist);
    }
    // A resistência ao rolamento: impulso angular contra a rotação relativa fora da normal, limitado por c · carga
    // (c = o coeficiente de rolamento em metros, o maior dos dois corpos).
    let c_roll = contacts[first].rolling_reach;
    if (c_roll > 0.0) {
        let w_rel  = (*s).w_a - (*s).w_b;
        let w_perp = w_rel - n * dot(w_rel, n);
        let old_l  = contacts[first].rolling;
        // O impulso angular que zera a rotação relativa: o inverso da soma das inércias inversas dos dois, no mundo.
        let spin   = rigid_inertia_matrix((*s).f_a, (*s).I_a) + rigid_inertia_matrix((*s).f_b, (*s).I_b)
            + mat3x3f(1e-12, 0.0, 0.0, 0.0, 1e-12, 0.0, 0.0, 0.0, 1e-12);
        var new_l  = old_l - mat3_inverse(spin) * w_perp;
        let max_l  = c_roll * load;
        let len_l  = length(new_l);
        if (len_l > max_l) { new_l *= max_l / max(len_l, 1e-12); }
        let l = new_l - old_l;
        contacts[first].rolling = new_l;
        rb_pair_push(s, c, vec3f(0.0), l);
        total.l += l;
    }
    return total;
}

// O impulso normal acumulado do par de primeiro contato `first` (a carga do atrito dele).
fn rb_pair_load(first: u32) -> f32 {
    let count = collision_contacts[first].count;
    var load = 0.0;
    for (var m = 0u; m < count; m++) { load += contacts[first + m].lambda_n; }
    return load;
}

// Soma nos corpos reais o impulso linear `p` no ponto de pose `c` e o angular puro `l` (A recebe +, B recebe −).
fn add_contact_impulse(c: RbContactPose, p: vec3f, l: vec3f) {
    add_body_delta(
        c.i, p * bodies[c.i].pos.w,
        rigid_inertia_apply(rb_inertia_frame(c.i), bodies[c.i].I_inv.xyz, cross(c.r_a, p) + l),
    );
    if (c.j != NONE) {
        add_body_delta(
            c.j, -p * bodies[c.j].pos.w,
            -rigid_inertia_apply(rb_inertia_frame(c.j), bodies[c.j].I_inv.xyz, cross(c.r_b, p) + l),
        );
    }
}

// A partida a quente, a cada subpasso: o impulso normal acumulado de cada contato e, no primeiro do bloco, o atrito do
// par (as tangentes e a torção), de volta nos corpos.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_warm_apply_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = contact_index(gid3, nwg);
    if (ci >= active_contacts()) { return; }
    let leader = collision_contacts[ci].first == ci;
    let wsf = rb_params.warm_start_factor;
    if (wsf <= 0.0) {
        contacts[ci].lambda_n = 0.0;
        if (leader) { contacts[ci].lambda_t = vec3f(0.0); }
        return;
    }
    let c = rb_contact_pose(ci);
    if (bodies[c.i].pos.w == 0.0) { return; }
    let n = collision_contacts[ci].normal;
    add_contact_impulse(c, n * contacts[ci].lambda_n * wsf, vec3f(0.0));
    if (leader) {
        // A resistência ao rolamento recomeça a cada subpasso: o teto dela é o do impulso normal do subpasso.
        contacts[ci].rolling = vec3f(0.0);
        let t1 = tangent_orthogonal(n);
        let t2 = cross(n, t1);
        let held = contacts[ci].lambda_t * wsf;
        add_contact_impulse(rb_patch_pose(ci), t1 * held.x + t2 * held.y, n * held.z);
    }
}

// O par `k` da cor de sobra: cada contato dele faz uma iteração de Jacobi sobre cópias dos corpos de massa dividida, e
// o impulso soma nos corpos reais (outros pares da cor de sobra tocam os mesmos corpos). O atrito do par, depois.
fn rb_solve_spare(k: u32, biased: bool) {
    if (k >= gcr_state_read[RB_COLOR_OVERFLOW]) { return; }
    let first = gcr_order_read[gcr_state_read[2u * GC_SLOTS + RB_COLOR_OVERFLOW] + k];
    let count = collision_contacts[first].count;
    let lead = rb_contact_pose(first);
    if (bodies[lead.i].pos.w == 0.0) { return; }
    var split_b = 1.0;
    if (lead.j != NONE) { split_b = split_of(lead.j); }
    let split_a = split_of(lead.i);
    for (var m = 0u; m < count; m++) {
        let c = rb_contact_pose(first + m);
        var s = rb_pair_state(c, split_a, split_b);
        add_contact_impulse(c, rb_solve_normal(first + m, c, &s, biased), vec3f(0.0));
    }
    let centre = rb_patch_pose(first);
    var s = rb_pair_state(centre, split_a, split_b);
    let friction = rb_solve_friction(first, centre, &s, rb_pair_load(first), biased);
    add_contact_impulse(centre, friction.p, friction.l);
}

// O par `k` da cor da região: as normais dos contatos dele em sequência e depois o atrito do par, lendo e escrevendo
// os corpos dele direto (nenhum outro par da cor os toca).
fn rb_solve_color(k: u32, biased: bool) {
    let color = rb_params.color;
    if (k >= gcr_state_read[color]) { return; }
    let first = gcr_order_read[gcr_state_read[2u * GC_SLOTS + color] + k];
    let count = collision_contacts[first].count;
    let lead = rb_contact_pose(first);
    if (bodies[lead.i].pos.w == 0.0) { return; }
    var s = rb_pair_state(lead, 1.0, 1.0);
    for (var m = 0u; m < count; m++) {
        rb_solve_normal(first + m, rb_contact_pose(first + m), &s, biased);
    }
    rb_solve_friction(first, rb_patch_pose(first), &s, rb_pair_load(first), biased);
    bodies[lead.i].vel = vec4f(s.v_a, bodies[lead.i].vel.w);
    bodies[lead.i].omega = vec4f(s.w_a, bodies[lead.i].omega.w);
    if (lead.j != NONE) {
        bodies[lead.j].vel = vec4f(s.v_b, bodies[lead.j].vel.w);
        bodies[lead.j].omega = vec4f(s.w_b, bodies[lead.j].omega.w);
    }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_solve_color_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    rb_solve_color(contact_index(gid3, nwg), true);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_relax_color_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    rb_solve_color(contact_index(gid3, nwg), false);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_solve_contacts_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    rb_solve_spare(contact_index(gid3, nwg), true);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_relax_contacts_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    rb_solve_spare(contact_index(gid3, nwg), false);
}

// A restituição, ao fim do passo: o contato que chegou com velocidade de aproximação acima do limiar e empurrou sai
// com a fração dela (o solve dos subpassos zera a velocidade normal; aqui ela é devolvida).
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_restitution_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = contact_index(gid3, nwg);
    if (ci >= active_contacts()) { return; }
    let restitution = contacts[ci].restitution;
    let approach = contacts[ci].approach;
    if (restitution == 0.0 || approach > -rb_params.restitution_threshold || contacts[ci].peak == 0.0) { return; }
    let c = rb_contact_pose(ci);
    if (bodies[c.i].pos.w == 0.0) { return; }
    let n = collision_contacts[ci].normal;
    var v_rel = contact_point_velocity(bodies[c.i].vel.xyz, bodies[c.i].omega.xyz, c.r_a);
    if (c.j != NONE) { v_rel -= contact_point_velocity(bodies[c.j].vel.xyz, bodies[c.j].omega.xyz, c.r_b); }
    // A massa do par como no solve dele: dividida na cor de sobra.
    let spare = contacts[ci].color == RB_COLOR_OVERFLOW;
    var split_b = 1.0;
    if (spare && c.j != NONE) { split_b = split_of(c.j); }
    var s = rb_pair_state(c, select(1.0, split_of(c.i), spare), split_b);
    let lambda = contacts[ci].lambda_n;
    let next = max(lambda - rb_pair_mass(&s, c, n) * (dot(v_rel, n) + restitution * approach), 0.0);
    contacts[ci].lambda_n = next;
    add_contact_impulse(c, n * (next - lambda), vec3f(0.0));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_apply_body_delta_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = contact_index(gid3, nwg);
    if (i >= rb_params.body_count) { return; }
    let dv = vec3f(
        fixed_to_f32(atomicExchange(&body_delta[i].dv_x, 0), RB_FIXED_SCALE),
        fixed_to_f32(atomicExchange(&body_delta[i].dv_y, 0), RB_FIXED_SCALE),
        fixed_to_f32(atomicExchange(&body_delta[i].dv_z, 0), RB_FIXED_SCALE),
    );
    let dw = vec3f(
        fixed_to_f32(atomicExchange(&body_delta[i].dw_x, 0), RB_FIXED_SCALE),
        fixed_to_f32(atomicExchange(&body_delta[i].dw_y, 0), RB_FIXED_SCALE),
        fixed_to_f32(atomicExchange(&body_delta[i].dw_z, 0), RB_FIXED_SCALE),
    );
    if (bodies[i].pos.w == 0.0) { return; }
    bodies[i].vel   = vec4f(bodies[i].vel.xyz + dv,   bodies[i].vel.w);
    bodies[i].omega = vec4f(bodies[i].omega.xyz + dw, bodies[i].omega.w);
}

// A partida a quente do passo seguinte: o impulso normal de cada contato (pela feição dele) e, no primeiro do bloco,
// o atrito do par (as tangentes e a torção, pela feição do atrito).
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_warm_store_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = contact_index(gid3, nwg);
    if (ci >= active_contacts()) { return; }
    if (rb_params.warm_capacity == 0u) { return; }
    let capacity = rb_params.warm_capacity;
    let c = collision_contacts[ci];
    rb_warm_store(capacity, c.a, c.b, c.feature, vec3f(contacts[ci].lambda_n, 0.0, 0.0));
    if (c.first == ci) { rb_warm_store(capacity, c.a, c.b, RB_PATCH_FEATURE, contacts[ci].lambda_t); }
}
