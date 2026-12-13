// A montagem do solver rígido (spec 004, R19; spec 046, R7 e R10): uma vez por passo, por contato da fase estreita
// (`collision_contacts`: só geometria), a linha do solve no mesmo índice — os dois corpos; o ponto do contato preso a
// cada um (no referencial do corpo: a separação de cada subpasso sai deles e da pose do momento); a massa efetiva na
// normal; a velocidade de aproximação antes do solve (para a restituição); e o impulso normal do passo anterior
// (partida a quente). E, na linha do primeiro contato do bloco de cada par, o atrito do par, resolvido num ponto só —
// o centro dos pontos do contato — mais a torção em volta da normal (spec 046, R13): com o atrito em cada ponto, os
// pontos de um contato de face ficam com forças tangenciais presas entre si, que alimentam um balanço que não
// amortece.
// Contador da lista compactada: [0] = contatos reservados na fase estreita.
// As massas: as dos corpos inteiros na ordem por cores; na cor de sobra, divididas pelos contatos de sobra de cada
// corpo (o solve Jacobi vê cada corpo com massa m/nᵢ). A cor de cada par vem da coloração (`GraphColorRounds`).

// Restituição combinada do par (padrão Bullet/Box2D).
fn rb_combine_restitution(a: f32, b: f32) -> f32 {
    return max(a, b);
}

// Impulsos da identidade (formas `a` e `b`, feição) gravados pelo solver no passo anterior (partida a quente): no
// primeiro passo do quadro, na fatia anterior do canal; nos outros, na atual (a do passo de antes); zero se ausentes.
fn rb_warm_start_of(a: u32, b: u32, feature: u32) -> vec3f {
    let capacity = rb_params.warm_capacity;
    if (capacity == 0u) { return vec3f(0.0); }
    if (rb_params.step == 0u) { return rb_warm_find_previous(capacity, a, b, feature); }
    return rb_warm_find(capacity, a, b, feature);
}

// O corpo de um lado do contato na montagem: a massa inversa e a inércia (divididas na cor de sobra), os eixos de
// inércia e o centro no bloco do corpo A.
struct RbBuildBody {
    inv: f32,
    I: vec3f,
    frame: vec4f,
    center: vec3f,
    rot: vec4f,
}

fn rb_build_body(rb: u32, rb_i: u32, spare: bool) -> RbBuildBody {
    // A massa dividida só na cor de sobra (Jacobi); na ordem por cores o par resolve sobre os corpos inteiros.
    let split = select(1.0, f32(max(rb_body_overflow_read[rb], 1u)), spare);
    return RbBuildBody(
        bodies[rb].pos.w * split,
        bodies[rb].I_inv.xyz * split,
        rigid_inertia_frame(bodies[rb].rot, bodies[rb].inertia_axes.xyz),
        // O contato está no bloco do corpo A (spec 044): o centro levado a ele pela diferença exata.
        relative_point(bodies[rb].block.xyz, bodies[rb].pos.xyz, bodies[rb_i].block.xyz, vec3f(0.0)),
        bodies[rb].rot,
    );
}

// 1 / (a resposta do corpo a um impulso em `dir` no braço `r`): o termo dele na massa efetiva.
fn rb_build_response(b: RbBuildBody, r: vec3f, dir: vec3f) -> f32 {
    return b.inv + rigid_inertia_response(b.frame, b.I, cross(r, dir));
}

@compute @workgroup_size(WORKGROUP_SIZE, 1, 1)
fn rb_build_lcp(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let ci = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // Só os contatos ativos da lista compactada deste passo.
    if (ci >= min(contact_counter[0], rb_params.max_contacts)) { return; }

    let contact = collision_contacts[ci];
    let rb_i = contact.body_a;
    let rb_j = contact.body_b;
    let n = contact.normal;
    let has_b = rb_j != NONE && rb_j < rb_params.body_count;
    // A cor do par (a da aresta do primeiro contato do bloco, `GraphColorRounds`).
    let color = gcr_color_read[contact.first];
    contacts[ci].color = color;
    let spare = color == RB_COLOR_OVERFLOW;
    let a = rb_build_body(rb_i, rb_i, spare);
    var b = RbBuildBody(0.0, vec3f(0.0), vec4f(0.0, 0.0, 0.0, 1.0), vec3f(0.0), vec4f(0.0, 0.0, 0.0, 1.0));
    if (has_b) { b = rb_build_body(rb_j, rb_i, spare); }

    // O ponto do contato em cada forma: o de B é o do registro; o de A está a uma folga dele, na normal.
    let on_b = contact.point;
    let on_a = on_b - n * contact.depth;
    let r_a = on_a - a.center;
    var k_n = rb_build_response(a, r_a, n);
    var approach = dot(contact_point_velocity(bodies[rb_i].vel.xyz, bodies[rb_i].omega.xyz, r_a), n);
    var restitution = bodies[rb_i].mat_props.x;
    // O ponto em B: preso ao corpo dele (parado ou não), ou fixo no mundo (a forma sem corpo).
    var anchor_b = on_b;
    if (has_b) {
        let r_b = on_b - b.center;
        k_n += rb_build_response(b, r_b, n);
        approach -= dot(contact_point_velocity(bodies[rb_j].vel.xyz, bodies[rb_j].omega.xyz, r_b), n);
        restitution = rb_combine_restitution(restitution, bodies[rb_j].mat_props.x);
        anchor_b = quat_rotate_vec_inv(b.rot, r_b);
    }
    contacts[ci].rb_idx      = rb_i;
    contacts[ci].rb_idx_b    = rb_j;
    contacts[ci].lambda_n    = rb_warm_start_of(contact.a, contact.b, contact.feature).x;
    contacts[ci].mass_n      = 1.0 / max(k_n, 1e-10);
    contacts[ci].approach    = approach;
    contacts[ci].peak        = 0.0;
    contacts[ci].restitution = restitution;
    contacts[ci].anchor_a    = quat_rotate_vec_inv(a.rot, r_a);
    contacts[ci].anchor_b    = anchor_b;
    if (contact.first != ci) { return; }

    // ── O atrito do par, na linha do primeiro contato: o centro dos pontos e o raio do contato ──────────────────
    var center = vec3f(0.0);
    for (var k = 0u; k < contact.count; k++) { center += collision_contacts[ci + k].point; }
    center /= f32(contact.count);
    var radius = 0.0;
    for (var k = 0u; k < contact.count; k++) { radius += length(collision_contacts[ci + k].point - center); }
    radius /= f32(contact.count);
    let t1 = tangent_orthogonal(n);
    let t2 = cross(n, t1);
    let p_a = center - a.center;
    var k_t1 = rb_build_response(a, p_a, t1);
    var k_t2 = rb_build_response(a, p_a, t2);
    // A torção: a resposta angular dos dois em volta da normal.
    var k_twist = rigid_inertia_response(a.frame, a.I, n);
    var friction = bodies[rb_i].mat_props.y;
    var static_friction = bodies[rb_i]._rb_pad.z;
    var rolling = bodies[rb_i]._rb_pad.y;
    var patch_b = center;
    if (has_b) {
        let p_b = center - b.center;
        k_t1 += rb_build_response(b, p_b, t1);
        k_t2 += rb_build_response(b, p_b, t2);
        k_twist += rigid_inertia_response(b.frame, b.I, n);
        friction = combine_mu(friction, bodies[rb_j].mat_props.y);
        static_friction = combine_mu(static_friction, bodies[rb_j]._rb_pad.z);
        rolling = max(rolling, bodies[rb_j]._rb_pad.y);
        patch_b = quat_rotate_vec_inv(b.rot, p_b);
    }
    contacts[ci].friction      = friction;
    // O estático nunca abaixo do dinâmico (um corpo sem estático declarado tem os dois iguais).
    contacts[ci].static_friction = max(static_friction, friction);
    contacts[ci].rolling_reach = rolling;
    contacts[ci].lambda_t      = rb_warm_start_of(contact.a, contact.b, RB_PATCH_FEATURE);
    contacts[ci].patch_radius  = radius;
    contacts[ci].mass_t        = vec3f(1.0 / max(k_t1, 1e-10), 1.0 / max(k_t2, 1e-10), 1.0 / max(k_twist, 1e-10));
    contacts[ci].patch_a       = quat_rotate_vec_inv(a.rot, p_a);
    contacts[ci].patch_b       = patch_b;
    contacts[ci].rolling       = vec3f(0.0);
}
