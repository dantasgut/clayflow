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

// Empurra a partícula para fora de todos os colliders, na ordem do conjunto.
fn contact_push_out(p: ptr<function, vec3f>, v: ptr<function, vec3f>, radius: f32, restitution: f32) {
    let n = collider_set_count();
    for (var k = 0u; k < n; k++) {
        let c = collider_set_contact(k, *p);
        contact_resolve(c.hit, p, v, radius + c.margin, restitution);
    }
}
