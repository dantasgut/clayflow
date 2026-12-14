// A resposta ao contato com a reação nos corpos donos (P7) — a mecânica dos corpos; a geometria do contato é do
// `collider_set`. O solver de partículas ou de nós chama a resposta que cabe a ele (o empurrão para fora com a
// restituição do corpo, a restrição do nó de grade, a pressão da fronteira dos fluidos) e o sólido que tem corpo
// recebe o impulso oposto.
// Requer: collider_set, collider_reaction, material_combine.

// A velocidade de aproximação abaixo da qual o contato não quica (m/s): a do solver de corpos rígidos
// (`restitution_threshold`). Abaixo dela a restituição só faria tremer o que está pousado.
const CONTACT_RESTITUTION_THRESHOLD: f32 = 0.5;

// A restituição do par entre a partícula (`own`, com as regras `rules` do material dela, na forma gravada) e o sólido
// do contato: a combinação com a do corpo dono do sólido, pela regra de maior código (spec 045, R4); a da partícula se o
// sólido não tem corpo.
fn contact_restitution_pair(owner: u32, own: f32, rules: u32) -> f32 {
    if (owner == COLLIDER_NO_OWNER) { return own; }
    let solid = material_rules(u32(collider_bodies[owner]._rb_pad.w));
    return material_combine(material_rules(rules).y, solid.y, own, collider_bodies[owner].mat_props.x);
}

// ── A reação nos corpos donos (P7) ────────────────────────────────────────────────────────────────────────────────
// Quem é empurrado por um collider de corpo rígido devolve o impulso ao corpo: a soma por corpo, em ponto fixo, no pool
// `RigidReaction` (`collider_reaction`, 12 palavras por corpo: 0..2 o impulso linear, 4..6 o angular em torno do centro
// do corpo, 8..10 a massa das partículas que o tocaram no quadro, por eixo), que o `RigidReactionFlow` aplica à
// velocidade e zera no fim da física do quadro. O impulso é o que a partícula perdeu para o sólido: a massa vezes a
// velocidade de aproximação no empurrão para fora, e o da pressão da fronteira sólida dos fluidos. O acoplamento é
// explícito (o corpo responde no quadro seguinte), estável enquanto a massa que o toca de um lado é menor que a dele:
// acima disso o estágio reduz a soma, eixo a eixo.

// Palavras por N·s (e por N·m·s, por kg) das somas: resolução de 1,5e-5, até ±16 000 por corpo e por quadro.
const CONTACT_REACTION_SCALE: f32 = 65536.0;
// Palavras por corpo.
const CONTACT_REACTION_STRIDE: u32 = 12u;

fn contact_reaction_word(x: f32) -> i32 {
    return i32(round(clamp(x * CONTACT_REACTION_SCALE, -1.0e9, 1.0e9)));
}

// O corpo `owner` deu o impulso `j` (N·s) em quem está em `p`: recebe o oposto, no mesmo ponto. `touching` é a massa
// de quem foi empurrado, por eixo (a massa vezes o quadrado da normal do contato), vezes a fração do quadro que esta
// passada representa (1 / passadas do solver no quadro); zero numa força que não é contato.
fn contact_react(owner: u32, p: vec3f, j: vec3f, touching: vec3f) {
    if (!collider_owner_moves(owner)) { return; }
    let t = cross(p - collider_owner_center(owner), -j);
    let b = owner * CONTACT_REACTION_STRIDE;
    atomicAdd(&collider_reaction[b], contact_reaction_word(-j.x));
    atomicAdd(&collider_reaction[b + 1u], contact_reaction_word(-j.y));
    atomicAdd(&collider_reaction[b + 2u], contact_reaction_word(-j.z));
    atomicAdd(&collider_reaction[b + 4u], contact_reaction_word(t.x));
    atomicAdd(&collider_reaction[b + 5u], contact_reaction_word(t.y));
    atomicAdd(&collider_reaction[b + 6u], contact_reaction_word(t.z));
    if (any(touching != vec3f(0.0))) {
        atomicAdd(&collider_reaction[b + 8u], contact_reaction_word(touching.x));
        atomicAdd(&collider_reaction[b + 9u], contact_reaction_word(touching.y));
        atomicAdd(&collider_reaction[b + 10u], contact_reaction_word(touching.z));
    }
}

// A partícula de raio `radius` contra um collider que pode ter dono: se penetra, sai pela normal; a velocidade
// refletida é a relativa à do corpo no ponto, e o corpo recebe o impulso que a partícula perde — a massa vezes a
// velocidade com que ela se aproximava do corpo. `v_react` é a velocidade com que a partícula chega (a do solver por
// velocidade; a das posições do substep, no solver por posição). Num solver em que a colisão roda `passes` vezes por
// substep (as iterações do PBF), cada passada leva 1/`passes` da aproximação, e não mais do que ela mesma empurrou para
// fora (`inv_dt` > 0: Δx·inv_dt) — a partícula presa dentro do corpo, que anda com ele, não dá impulso por mais fundo
// que esteja. `share`: a fração do quadro desta passada (1 / passadas do solver no quadro), para a massa que toca o
// corpo. Contra o estático, as contas são as de `contact_resolve`.
fn contact_resolve_coupled(
    c: ColliderContact,
    p: ptr<function, vec3f>,
    v: ptr<function, vec3f>,
    radius: f32,
    restitution: f32,
    rules: u32,
    v_react: vec3f,
    passes: f32,
    inv_dt: f32,
    mass: f32,
    share: f32,
) {
    let hit = c.hit;
    if (hit.dist >= radius) { return; }
    let push = radius - hit.dist;
    *p += push * hit.normal;
    let vb = collider_owner_velocity(c.owner, *p);
    let vn = dot(*v - vb, hit.normal);
    let e = contact_restitution_pair(c.owner, restitution, rules);
    if (vn < 0.0) { *v -= (1.0 + e) * vn * hit.normal; }
    if (!collider_owner_moves(c.owner)) { return; }
    var approach = max(-dot(v_react - vb, hit.normal), 0.0) / passes;
    if (inv_dt > 0.0) { approach = min(approach, push * inv_dt); }
    if (approach > 0.0) {
        contact_react(c.owner, *p, mass * approach * hit.normal, mass * share * hit.normal * hit.normal);
    }
}

// Empurra a partícula para fora dos colliders perto dela (a até o dobro do raio: o que ela só toca depois de sair de
// outro), na ordem do conjunto, com a reação nos corpos donos.
fn contact_push_out_coupled(
    p: ptr<function, vec3f>,
    v: ptr<function, vec3f>,
    radius: f32,
    restitution: f32,
    rules: u32,
    v_react: vec3f,
    passes: f32,
    inv_dt: f32,
    mass: f32,
    share: f32,
) {
    var near = collision_near_begin(*p, 2.0 * radius);
    while (collision_near_next(&near)) {
        let c = collider_set_contact(near.shape, *p);
        contact_resolve_coupled(c, p, v, radius + c.margin, restitution, rules, v_react, passes, inv_dt, mass, share);
    }
}

// O atrito do par entre a partícula (`own`: o estático e o dinâmico do material dela, com as regras `rules`) e o
// sólido do contato: a combinação com o do corpo dono do sólido (o estático em `_rb_pad.z`, o dinâmico em
// `mat_props.y`) pela regra de maior código, ou o da partícula se o sólido não tem corpo — a regra do solver de corpos
// rígidos (spec 045, R4).
fn contact_friction_pair(owner: u32, own: vec2f, rules: u32) -> vec2f {
    if (owner == COLLIDER_NO_OWNER) { return own; }
    let solid = collider_bodies[owner];
    let rule_a = material_rules(rules).x;
    let rule_b = material_rules(u32(solid._rb_pad.w)).x;
    return vec2f(
        material_combine(rule_a, rule_b, own.x, solid._rb_pad.z),
        material_combine(rule_a, rule_b, own.y, solid.mat_props.y),
    );
}

// Empurra a partícula de um solver de posição para fora dos colliders perto dela, com a reação nos corpos donos (as
// contas de `contact_resolve_coupled`), e o atrito contra o sólido (spec 046, T061; Müller et al., "Unified Particle
// Physics for Real-Time Applications", 2014): o deslocamento tangencial da partícula no subpasso, relativo ao ponto do
// sólido (desde `start`), é desfeito por inteiro quando cabe em μ estático · a penetração (prende); senão, reduzido de
// μ dinâmico · a penetração (escorrega). O sólido que se move recebe a reação tangencial. `friction`: o estático e o
// dinâmico do material da partícula; `restitution` e `rules`, a restituição e as regras dele. A restituição (spec 045,
// T035): a partícula que chega mais rápido que o limiar sai com a fração `e` da velocidade normal com que chegou — a
// posição do fim do subpasso é a que dá essa velocidade às posições, e a fase comum a tira delas.
fn contact_push_out_frictional(
    p: ptr<function, vec3f>,
    radius: f32,
    start: vec3f,
    inv_dt: f32,
    mass: f32,
    share: f32,
    friction: vec2f,
    restitution: f32,
    rules: u32,
) {
    var v = vec3f(0.0);
    let v_react = (*p - start) * inv_dt;
    var near = collision_near_begin(*p, 2.0 * radius);
    while (collision_near_next(&near)) {
        let c = collider_set_contact(near.shape, *p);
        let reach = radius + c.margin;
        if (c.hit.dist >= reach) { continue; }
        let push = reach - c.hit.dist;
        let n = c.hit.normal;
        let approach = -dot(v_react - collider_owner_velocity(c.owner, *p), n);
        contact_resolve_coupled(c, p, &v, reach, 0.0, rules, v_react, 1.0, inv_dt, mass, share);
        let e = contact_restitution_pair(c.owner, restitution, rules);
        if (e > 0.0 && approach > CONTACT_RESTITUTION_THRESHOLD) {
            // A velocidade normal de saída, relativa ao sólido, é e · a de chegada: a posição vai à normal em que o
            // deslocamento do subpasso (desde `start`, menos o do sólido) dá essa velocidade — nunca para dentro.
            let vb = collider_owner_velocity(c.owner, *p);
            let moved = dot(*p - start - vb / inv_dt, n);
            let lift = max(e * approach / inv_dt - moved, 0.0);
            *p += n * lift;
            if (collider_owner_moves(c.owner)) { contact_react(c.owner, *p, mass * lift * inv_dt * n, vec3f(0.0)); }
        }
        let mu = contact_friction_pair(c.owner, friction, rules);
        if (!(mu.y > 0.0 || mu.x > 0.0)) { continue; }
        let rel = (*p - start) - collider_owner_velocity(c.owner, *p) / inv_dt;
        let tangential = rel - n * dot(rel, n);
        let len = length(tangential);
        var removed = tangential;
        if (len > max(mu.x, mu.y) * push) { removed = tangential * min(mu.y * push / max(len, 1e-12), 1.0); }
        *p -= removed;
        if (collider_owner_moves(c.owner)) { contact_react(c.owner, *p, -mass * removed * inv_dt, vec3f(0.0)); }
    }
}

// A pressão da fronteira sólida dos fluidos deu o impulso `j` (N·s) na partícula em `p`, que está a menos de `reach`
// de um corpo: o corpo recebe o oposto da parte de `j` que empurra a partícula para fora dele. O termo da fronteira
// soma todos os sólidos em volta (o chão, as paredes): a parte ao longo da normal do corpo é a dele. É uma força de
// pressão, não um contato: não entra na massa que toca o corpo.
fn contact_react_pressure(p: vec3f, reach: f32, j: vec3f) {
    if (all(j == vec3f(0.0))) { return; }
    let body = collider_set_nearest_body(p, reach);
    if (body.owner == COLLIDER_NO_OWNER) { return; }
    let out = dot(j, body.normal);
    if (out > 0.0) { contact_react(body.owner, p, out * body.normal, vec3f(0.0)); }
}

// Nó de grade de massa `mass` a menos de `band` da superfície (ou dentro): perde a componente normal entrante da
// velocidade, relativa à do corpo no ponto (deslizamento livre), e o corpo recebe o impulso oposto inteiro — na grade
// a restrição é a força de pressão do material sobre o sólido, somada a cada substep. A faixa de uma célula mantém as
// partículas fora do collider sem mover posições (o volume das partículas fica coerente com o J).
fn contact_constrain_coupled(
    c: ColliderContact,
    p: vec3f,
    v: ptr<function, vec3f>,
    band: f32,
    mass: f32,
    share: f32,
    friction: f32,
) {
    let hit = c.hit;
    // A faixa da condição de contorno (C14). No corpo que se move, um quarto de célula: a célula tem dois espaçamentos
    // de partícula, e com o centro parado a meio espaçamento o material acaba na superfície do corpo — o empuxo certo
    // (com uma faixa maior ele boiava como se fosse mais largo). No sólido fixo, meia célula, e o nó dentro dele parado:
    // dentro de uma parede fina a face mais próxima já é a de fora e a normal inverte. A placa fina contra o que vem
    // rápido é segurada pela partícula (a varredura contínua). Com a faixa de uma célula, a água ficava a uma célula da
    // parede, e num tanque pequeno subia pela área que a folga tirava.
    let moves = collider_owner_moves(c.owner);
    if (hit.dist >= select(0.5, 0.25, moves) * band) { return; }
    if (!moves && hit.dist < 0.0) {
        *v = vec3f(0.0);
        return;
    }
    let vb = collider_owner_velocity(c.owner, p);
    let vn = dot(*v - vb, hit.normal);
    if (vn < 0.0) {
        *v -= vn * hit.normal;
        contact_react(c.owner, p, -mass * vn * hit.normal, mass * share * hit.normal * hit.normal);
        // O atrito (spec 045, T037): a velocidade tangencial relativa ao sólido perde até μ · a normal que o nó perdeu
        // (o cone de Coulomb), com μ combinado com o do corpo dono; o corpo recebe o oposto.
        let mu = contact_friction_pair(c.owner, vec2f(friction), 0u).y;
        if (mu > 0.0) {
            let rel = *v - vb;
            let vt = rel - hit.normal * dot(rel, hit.normal);
            let len = length(vt);
            if (len > 1e-12) {
                let dv = vt * min(mu * -vn / len, 1.0);
                *v -= dv;
                contact_react(c.owner, p, -mass * dv, vec3f(0.0));
            }
        }
    }
}

// A restrição do nó contra os colliders a até a faixa dele, na ordem do conjunto, com o atrito `friction` do nó.
fn contact_constrain_set_coupled(
    p: vec3f,
    v: ptr<function, vec3f>,
    band: f32,
    mass: f32,
    share: f32,
    friction: f32,
) {
    var near = collision_near_begin(p, band);
    while (collision_near_next(&near)) {
        contact_constrain_coupled(collider_set_contact(near.shape, p), p, v, band, mass, share, friction);
    }
}
