// A montagem do solver rígido (spec 004, R19; spec 046, R7 e R10): uma vez por passo, por contato da fase estreita
// (`collision_contacts`: só geometria), a linha do solve no mesmo índice — os dois corpos; o ponto do contato preso a
// cada um (no referencial do corpo: a separação de cada subpasso sai deles e da pose do momento); a velocidade de
// aproximação antes do solve (para a restituição); e o impulso normal do passo anterior
// (partida a quente). E, na linha do primeiro contato do bloco de cada par, o atrito do par, resolvido num ponto só —
// o centro dos pontos do contato — mais a torção em volta da normal (spec 046, R13): com o atrito em cada ponto, os
// pontos de um contato de face ficam com forças tangenciais presas entre si, que alimentam um balanço que não
// amortece.
// Contador da lista compactada: [0] = contatos reservados na fase estreita. A cor de cada par vem da coloração
// (`GraphColorRounds`). As massas efetivas são do solve, com os braços do momento (`rb_pair_mass`).

// As regras de combinação do material do corpo (spec 045, R4), gravadas no registro (`_rb_pad.w`, `combineRules`).
fn rb_rules(body: u32) -> vec2u {
    return material_rules(u32(bodies[body]._rb_pad.w));
}

// Impulsos da identidade (formas `a` e `b`, feição) gravados pelo solver no passo anterior (partida a quente): no
// primeiro passo do quadro, na fatia anterior do canal; nos outros, na atual (a do passo de antes); zero se ausentes.
fn rb_warm_start_of(a: u32, b: u32, feature: u32) -> vec3f {
    let capacity = rb_params.warm_capacity;
    if (capacity == 0u) { return vec3f(0.0); }
    if (rb_params.step == 0u) { return rb_warm_find_previous(capacity, a, b, feature); }
    return rb_warm_find(capacity, a, b, feature);
}

// O corpo de um lado do contato na montagem: o centro no bloco do corpo A e a rotação.
struct RbBuildBody {
    center: vec3f,
    rot: vec4f,
}

fn rb_build_body(rb: u32, rb_i: u32) -> RbBuildBody {
    return RbBuildBody(
        // O contato está no bloco do corpo A (spec 044): o centro levado a ele pela diferença exata.
        relative_point(bodies[rb].block.xyz, bodies[rb].pos.xyz, bodies[rb_i].block.xyz, vec3f(0.0)),
        bodies[rb].rot,
    );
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
    let a = rb_build_body(rb_i, rb_i);
    var b = RbBuildBody(vec3f(0.0), vec4f(0.0, 0.0, 0.0, 1.0));
    if (has_b) { b = rb_build_body(rb_j, rb_i); }

    // O ponto do contato em cada forma: o de B é o do registro; o de A está a uma folga dele, na normal.
    let on_b = contact.point;
    let on_a = on_b - n * contact.depth;
    let r_a = on_a - a.center;
    var approach = dot(contact_point_velocity(bodies[rb_i].vel.xyz, bodies[rb_i].omega.xyz, r_a), n);
    var restitution = bodies[rb_i].mat_props.x;
    // O ponto em B: preso ao corpo dele (parado ou não), ou fixo no mundo (a forma sem corpo).
    var anchor_b = on_b;
    if (has_b) {
        let r_b = on_b - b.center;
        approach -= dot(contact_point_velocity(bodies[rb_j].vel.xyz, bodies[rb_j].omega.xyz, r_b), n);
        restitution = material_combine(rb_rules(rb_i).y, rb_rules(rb_j).y, restitution, bodies[rb_j].mat_props.x);
        anchor_b = quat_rotate_vec_inv(b.rot, r_b);
    }
    contacts[ci].rb_idx      = rb_i;
    contacts[ci].rb_idx_b    = rb_j;
    contacts[ci].lambda_n    = rb_warm_start_of(contact.a, contact.b, contact.feature).x;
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
    var friction = bodies[rb_i].mat_props.y;
    var static_friction = bodies[rb_i]._rb_pad.z;
    var rolling = bodies[rb_i]._rb_pad.y;
    var patch_b = center;
    if (has_b) {
        let p_b = center - b.center;
        let rule_i = rb_rules(rb_i).x;
        let rule_j = rb_rules(rb_j).x;
        friction = material_combine(rule_i, rule_j, friction, bodies[rb_j].mat_props.y);
        static_friction = material_combine(rule_i, rule_j, static_friction, bodies[rb_j]._rb_pad.z);
        rolling = max(rolling, bodies[rb_j]._rb_pad.y);
        patch_b = quat_rotate_vec_inv(b.rot, p_b);
    }
    contacts[ci].friction      = friction;
    // O estático nunca abaixo do dinâmico (um corpo sem estático declarado tem os dois iguais).
    contacts[ci].static_friction = max(static_friction, friction);
    contacts[ci].rolling_reach = rolling;
    contacts[ci].lambda_t      = rb_warm_start_of(contact.a, contact.b, RB_PATCH_FEATURE);
    contacts[ci].patch_radius  = radius;
    contacts[ci].patch_a       = quat_rotate_vec_inv(a.rot, p_a);
    contacts[ci].patch_b       = patch_b;
    contacts[ci].rolling       = vec3f(0.0);
}
