// A sombra das nuvens na luz do sol do `Sky` (spec 041, R11): contribuição ao ponto `light_transmission` — quem recebe
// a luz do sol (o chão, a água, os objetos, as sondas da GI, a névoa, a própria nuvem) a recebe × a transmitância das
// nuvens até o disco do sol pelo mapa visto do sol (a penumbra); as outras direcionais, × a transmitância
// das nuvens na direção delas (spec 042: a extinção lida do mesmo mapa, `cloud_shadow_other_light`); as luzes locais
// passam sem mudança.
// Requer: sky, cloud_shadow_lookup.

fn light_transmission(light: u32, p: vec3f) -> vec3f {
    if (light == clouds.sunLight.x) { return vec3f(cloud_shadow_transmittance_disk(p, clouds.sunLux.w)); }
    return vec3f(cloud_shadow_other_light(light, p));
}
