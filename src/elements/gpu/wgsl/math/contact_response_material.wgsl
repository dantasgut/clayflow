// A resposta de uma partícula sem massa ao contato com o material do par (spec 047, T028): sai de dentro do sólido pela
// normal; a componente normal da velocidade relativa ao sólido que entrava sai com a restituição do par (acima do
// limiar de velocidade; abaixo, para), e a tangencial perde pelo atrito dinâmico do par o que o impulso normal permite
// (Coulomb: |Δv_t| ≤ μ |Δv_n|). Sem reação no sólido (as partículas de efeito não têm massa na simulação).
// Requer: collider_set, contact_material.

// O toque de uma partícula: se tocou algum collider e o corpo dono do primeiro que tocou (`COLLIDER_NO_OWNER`: sem
// corpo).
struct ContactTouch {
    touched: bool,
    owner: u32,
}

// Empurra a partícula de raio `radius` para fora dos colliders perto dela, na ordem do conjunto; devolve o toque.
// `friction`: o estático e o dinâmico do material dela; `restitution` e `rules`, a restituição e as regras dele.
fn contact_push_out_material(
    p: ptr<function, vec3f>,
    v: ptr<function, vec3f>,
    radius: f32,
    restitution: f32,
    friction: vec2f,
    rules: u32,
) -> ContactTouch {
    var touch = ContactTouch(false, COLLIDER_NO_OWNER);
    var near = collision_near_begin(*p, 2.0 * radius);
    while (collision_near_next(&near)) {
        let c = collider_set_contact(near.shape, *p);
        let r = radius + c.margin;
        if (c.hit.dist >= r) { continue; }
        if (!touch.touched) { touch = ContactTouch(true, c.owner); }
        let n = c.hit.normal;
        *p += (r - c.hit.dist) * n;
        let vb = collider_owner_velocity(c.owner, *p);
        let rel = *v - vb;
        let vn = dot(rel, n);
        if (vn >= 0.0) { continue; }
        let e = select(0.0, contact_restitution_pair(c.owner, restitution, rules), -vn > CONTACT_RESTITUTION_THRESHOLD);
        let mu = contact_friction_pair(c.owner, friction, rules).y;
        let vt = rel - vn * n;
        let lt = length(vt);
        let dvn = -(1.0 + e) * vn;
        let kept = select(vec3f(0.0), vt * max(0.0, 1.0 - mu * dvn / max(lt, 1e-12)), lt > 1e-9);
        *v = vb + kept - e * vn * n;
    }
    return touch;
}
