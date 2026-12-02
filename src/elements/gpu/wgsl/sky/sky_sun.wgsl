// O sol do céu lido da luz dele (spec 042, T054): a direcional do `Sky` no pool `Light`, pelo slot (`sky.sunSlot`) — a
// direção, a cor, a intensidade e o disco de `source` declarados uma vez na luz, sem cópia nos parâmetros do céu. Sem
// sol no pool (o slot vazio), o sol a pino e apagado.
// Requer: sky, lights, NONE.

/** A direção para o sol. */
fn sky_sun_direction() -> vec3f {
    if (sky.sunSlot == NONE) { return vec3f(0.0, 1.0, 0.0); }
    let d = lights[sky.sunSlot].direction.xyz;
    let n = length(d);
    if (n <= 0.0) { return vec3f(0.0, 1.0, 0.0); }
    return -d / n;
}

/** A iluminância do sol no topo da atmosfera (cor × lux). */
fn sky_sun_illuminance() -> vec3f {
    if (sky.sunSlot == NONE) { return vec3f(0.0); }
    let l = lights[sky.sunSlot];
    return l.color.rgb * l.intensity;
}

/** O raio angular do disco do sol (rad; 0: uma direção, sem disco). */
fn sky_sun_radius() -> f32 {
    if (sky.sunSlot == NONE) { return 0.0; }
    return lights[sky.sunSlot].source.x;
}

/** O disco do sol aparece no fundo: pedido no céu (`sunDisk`) e a luz tem disco (o raio angular acima de 0). */
fn sky_sun_disk() -> bool {
    return sky.sunDisk != 0u && sky_sun_radius() > 0.0;
}
