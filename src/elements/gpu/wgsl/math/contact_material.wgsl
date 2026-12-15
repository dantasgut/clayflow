// O material do par num contato com um collider (spec 045, R4; spec 047, T028): a restituição e o atrito da partícula
// combinados com os do corpo dono do sólido, pela regra de maior código; o limiar de velocidade abaixo do qual o contato
// não quica. Comum aos solvers que reagem no sólido (`contact_reaction`) e às partículas sem massa
// (`contact_response_material`).
// Requer: collider_set, material_combine.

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
