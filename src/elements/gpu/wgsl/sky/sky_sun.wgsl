// O sol do céu lido da luz dele (spec 042, T054): a direcional do `Sky` no pool `Light`, pelo slot (`sky.sunSlot`) — a
// direção, a cor, a intensidade e o disco de `source` declarados uma vez na luz, sem cópia nos parâmetros do céu. Sem
// sol no pool (o slot vazio), o sol a pino e apagado.
// Requer: sky, lights, NONE.

/** Luzes direcionais que iluminam a atmosfera, no máximo (`sky.lights`: o sol do céu no x, as outras depois). */
const SKY_LIGHTS: u32 = 4u;

/** O slot no pool da `k`-ésima luz direcional do céu (`NONE`: sem luz no lugar, ou a luz deixou de ser direcional). */
fn sky_light_slot(k: u32) -> u32 {
    if (k >= SKY_LIGHTS) { return NONE; }
    let slot = sky.lights[k];
    if (slot >= arrayLength(&lights) || lights[slot].kind != 0u) { return NONE; }
    return slot;
}

/** A iluminância da `k`-ésima luz do céu no topo da atmosfera (cor × lux; 0 sem ela). */
fn sky_light_illuminance(k: u32) -> vec3f {
    let slot = sky_light_slot(k);
    if (slot == NONE) { return vec3f(0.0); }
    return lights[slot].color.rgb * lights[slot].intensity;
}

/** A direção para a `k`-ésima luz do céu (o zênite sem ela). */
fn sky_light_direction(k: u32) -> vec3f {
    let slot = sky_light_slot(k);
    if (slot == NONE) { return vec3f(0.0, 1.0, 0.0); }
    let d = lights[slot].direction.xyz;
    let n = length(d);
    if (n <= 0.0) { return vec3f(0.0, 1.0, 0.0); }
    return -d / n;
}

/**
 * A escala das tabelas que somam a luz de todas as direcionais do céu (a perspectiva aérea e o déficit da sombra; spec
 * 042): o maior canal da iluminância entre elas. As tabelas guardam a soma com cada luz pesada por
 * `sky_light_weight` e quem as lê multiplica por esta escala — com o sol sozinho, a tabela por unidade de iluminância.
 */
fn sky_lights_scale() -> f32 {
    var scale = 0.0;
    for (var k = 0u; k < SKY_LIGHTS; k++) {
        let e = sky_light_illuminance(k);
        scale = max(scale, max(e.r, max(e.g, e.b)));
    }
    return scale;
}

/** O peso da `k`-ésima luz do céu nas tabelas que somam todas: a iluminância dela sobre a escala (0 sem luz). */
fn sky_light_weight(k: u32) -> vec3f {
    let scale = sky_lights_scale();
    if (scale <= 0.0) { return vec3f(0.0); }
    return sky_light_illuminance(k) / scale;
}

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
