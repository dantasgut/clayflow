// A sombra das nuvens na luz do sol do `Sky` (spec 041, R11): contribuição ao ponto `light_transmission` — quem recebe
// a luz do sol (o chão, a água, os objetos, as sondas da GI, a névoa, a própria nuvem) a recebe × a transmitância das
// nuvens até o disco do sol pelo mapa visto do sol (a penumbra); as outras direcionais, × a transmitância
// das nuvens na direção delas (spec 042: a extinção lida do mesmo mapa, `cloud_shadow_other_light`); as luzes locais
// passam sem mudança.
// O mapa é do mundo absoluto: o ponto, do referencial das matrizes ligadas, chega a ele por `camera_absolute_offset`
// (spec 044).
// Requer: sky, cloud_shadow_lookup, camera_space, active_camera.

fn light_transmission(light: u32, p_frame: vec3f) -> vec3f {
    let p = p_frame + camera_absolute_offset(active_camera.slot);
    if (light == clouds.sunLight.x) { return vec3f(cloud_shadow_transmittance_disk(p, clouds.sunLux.w)); }
    return vec3f(cloud_shadow_other_light(light, p));
}
