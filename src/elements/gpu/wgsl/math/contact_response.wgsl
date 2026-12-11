// A resposta de uma partícula ao contato com um collider (a mecânica do corpo; a geometria do contato é do
// `collider_set`): sai de dentro do sólido pela normal e perde ou reflete a velocidade normal com que entrava, pela
// restituição do corpo. Sem reação no sólido: para quem não tem massa na simulação (as partículas dos emissores, o
// spray e a espuma). Quem devolve impulso aos corpos rígidos usa `contact_reaction`.
// Requer: collider_set.

// Partícula de raio `radius`: se penetra, sai pela normal e a componente normal entrante da velocidade é refletida com
// a restituição dada.
fn contact_resolve(
    hit: ColliderHit,
    p: ptr<function, vec3f>,
    v: ptr<function, vec3f>,
    radius: f32,
    restitution: f32,
) {
    if (hit.dist >= radius) { return; }
    *p += (radius - hit.dist) * hit.normal;
    let vn = dot(*v, hit.normal);
    if (vn < 0.0) { *v -= (1.0 + restitution) * vn * hit.normal; }
}

// Empurra a partícula para fora dos colliders perto dela, na ordem do conjunto. O alcance da procura é o dobro do raio:
// cobre o collider que a partícula só toca depois de sair de outro.
fn contact_push_out(p: ptr<function, vec3f>, v: ptr<function, vec3f>, radius: f32, restitution: f32) {
    var near = collision_near_begin(*p, 2.0 * radius);
    while (collision_near_next(&near)) {
        let c = collider_set_contact(near.shape, *p);
        contact_resolve(c.hit, p, v, radius + c.margin, restitution);
    }
}
