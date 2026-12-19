// A luz que uma partícula emite (spec 047, T070): a radiância dela pelo material — `emission.x` a intensidade (0: não
// emite) e `emission.y` de onde vem a cor (0: a cor da partícula; 1: o corpo negro à temperatura dela, o atributo
// `temperature` — a cor e a intensidade seguem a temperatura que cai). A mesma conta para quem desenha a partícula e
// para a esfera dela na estrutura de raios (o que ilumina a cena).
// Requer: blackbody e o módulo do desenho do layout dos atributos do corpo (`particle_look_temperature`).

fn particle_emitted(slot: u32, color: vec3f, emission: vec2f) -> vec3f {
    if (!(emission.x > 0.0)) { return vec3f(0.0); }
    if (emission.y > 0.5) { return emission.x * blackbody_radiance(particle_look_temperature(slot, 0.0)); }
    return emission.x * max(color, vec3f(0.0));
}
