// Os sólidos da película de água (`field_film.wgsl`, spec 034): a distância com sinal ao sólido mais próximo — os
// colliders e as paredes do domínio —, a normal dele e a superfície física dele. O passo da película desce e espalha a
// água sobre eles; a deposição só molha onde há sólido; o pingo sai de onde ele acaba.
// Requer: fluid_field, field_common, field_film, collider_surface.

/** Distância das paredes do domínio (o chão e os quatro lados; 3e38 no domínio aberto). */
fn field_film_walls(p: vec3f) -> f32 {
    if (fluid_field.filmBoundsMin.w < 0.5) { return 3.0e38; }
    let lo = fluid_field.filmBoundsMin.xyz;
    let hi = fluid_field.filmBoundsMax.xyz;
    return min(p.y - lo.y, min(min(p.x - lo.x, hi.x - p.x), min(p.z - lo.z, hi.z - p.z)));
}

/**
 * O alcance da consulta dos sólidos (spec 046, R14): quem lê a distância só a compara com até duas células, ou com o
 * raio do pingo — duas células mais o raio cobrem tudo, e a consulta visita só as formas perto (não a tabela inteira).
 */
fn field_film_reach() -> f32 {
    return 2.0 * field_film_size() + fluid_field.filmShape.w;
}

/** A parede do domínio mais perto: a distância e a normal dela (3e38 no domínio aberto). */
fn field_film_walls_hit(p: vec3f) -> ColliderHit {
    if (fluid_field.filmBoundsMin.w < 0.5) { return ColliderHit(3.0e38, vec3f(0.0, 1.0, 0.0)); }
    let lo = fluid_field.filmBoundsMin.xyz;
    let hi = fluid_field.filmBoundsMax.xyz;
    var best = ColliderHit(p.y - lo.y, vec3f(0.0, 1.0, 0.0));
    if (p.x - lo.x < best.dist) { best = ColliderHit(p.x - lo.x, vec3f(1.0, 0.0, 0.0)); }
    if (hi.x - p.x < best.dist) { best = ColliderHit(hi.x - p.x, vec3f(-1.0, 0.0, 0.0)); }
    if (p.z - lo.z < best.dist) { best = ColliderHit(p.z - lo.z, vec3f(0.0, 0.0, 1.0)); }
    if (hi.z - p.z < best.dist) { best = ColliderHit(hi.z - p.z, vec3f(0.0, 0.0, -1.0)); }
    return best;
}

/**
 * O sólido mais perto de `p` — os colliders a até o alcance e as paredes do domínio —, com a distância com sinal e a
 * normal dele (a da própria forma: uma consulta só; 3e38 além do alcance).
 */
fn field_film_hit(p: vec3f) -> ColliderHit {
    let a = collider_set_nearest(p, field_film_reach());
    let w = field_film_walls_hit(p);
    if (w.dist < a.dist) { return w; }
    return a;
}

/** Distância com sinal ao sólido mais próximo: os colliders e as paredes do domínio (3e38 além do alcance). */
fn field_film_solid(p: vec3f) -> f32 {
    return field_film_hit(p).dist;
}

/** A entrada da tabela das superfícies no ponto `p`: a do collider mais próximo, ou a padrão junto a uma parede. */
fn field_film_surface_at(p: vec3f) -> u32 {
    let reach = field_film_reach();
    if (field_film_walls(p) < collider_set_distance_within(p, reach)) { return 0u; }
    return collider_set_surface(p, reach);
}

/** Normal do sólido mais perto de `p` (a da forma, ou a da parede). */
fn field_film_solid_normal(p: vec3f) -> vec3f {
    return field_film_hit(p).normal;
}
