// A luz das fontes num ponto de um meio participante (spec 042, R11), num lugar só: a luz de cada fonte pela fase do
// meio — a fonte sem área pelo ponto dela, a de área pela média de pontos da área (R3) —, a escolha entre muitas fontes
// pela regra comum (R8, `light_choose`) e o meio que a luz atravessa até o ponto (`light_transmission`). A sombra é de
// quem chama: a amostra (`medium_light_sample`, `medium_light_choose`) traz a direção e a distância da fonte, e cada
// sistema multiplica a radiância pela sombra dele — por raio na estrutura de raios, pelo mapa de sombra, atravessando a
// borda de um meio ou pela nuvem até a fonte.
// Requer: NONE, lights, LIGHT_LIMIT, light_incoming, medium_phase, light_choose, color, light_transmission.

/** Lado máximo da grade de pontos de uma fonte de área. */
const MEDIUM_LIGHT_SIDE: u32 = 4u;

/**
 * A luz da fonte `i` que chega a `p` e o meio de fase `phase` espalha para quem vê na direção `dir` (do observador para
 * o ponto), sem a sombra: a fonte sem área pelo ponto dela; a de área, a média de `side`² pontos da grade dela,
 * deslocada de `turn`. A fonte `skip` não conta (`NONE`: todas contam) — a que quem chama
 * trata por outro caminho (o sol das nuvens, pelo mapa visto dele).
 */
fn medium_light_phased(i: u32, p: vec3f, dir: vec3f, phase: MediumPhase, turn: vec2f, side: u32,
    skip: u32) -> vec3f {
    if (i == skip) { return vec3f(0.0); }
    let light = lights[i];
    if (light.kind != 3u || light_source_shape(light) == LIGHT_SHAPE_NONE || light.source.x <= 0.0) {
        let inc = light_incoming(light, p);
        return inc.radiance * medium_phase(phase, dot(inc.l, dir));
    }
    let n = clamp(side, 1u, MEDIUM_LIGHT_SIDE);
    var sum = vec3f(0.0);
    for (var k = 0u; k < MEDIUM_LIGHT_SIDE * MEDIUM_LIGHT_SIDE; k++) {
        if (k >= n * n) { break; }
        let inc = light_source_point(light, p, (vec2f(f32(k % n), f32(k / n)) + turn) / f32(n));
        sum += inc.radiance * medium_phase(phase, dot(inc.l, dir));
    }
    return sum / f32(n * n);
}

/**
 * A luz de uma fonte espalhada num ponto do meio, sem a sombra: a fonte, a radiância (pela fase e pelo meio até o ponto;
 * na escolhida entre muitas, já com o peso da escolha) e a direção e a distância do centro dela, para a sombra de quem
 * chama. Radiância 0: nada chega.
 */
struct MediumLightSample {
    light: u32,
    radiance: vec3f,
    l: vec3f,
    dist: f32,
}

/** As fontes do pool que contam: as `used` primeiras, até o teto. */
fn medium_light_count(used: u32) -> u32 {
    return min(min(used, arrayLength(&lights)), LIGHT_LIMIT);
}

/** A luz da fonte `i` espalhada em `p` para quem vê na direção `dir`, sem a sombra. */
fn medium_light_sample(i: u32, p: vec3f, dir: vec3f, phase: MediumPhase, turn: vec2f, side: u32,
    skip: u32) -> MediumLightSample {
    let phased = medium_light_phased(i, p, dir, phase, turn, side, skip);
    if (all(phased <= vec3f(0.0))) { return MediumLightSample(i, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 0.0); }
    let inc = light_incoming(lights[i], p);
    return MediumLightSample(i, phased * light_transmission(i, p), inc.l, inc.dist);
}

/**
 * Uma fonte escolhida entre as `used` primeiras pela luz sem sombra (`light_choose`), com o peso da escolha na
 * radiância. `turn` desloca os pontos das fontes de área (`side`² por fonte) e `seed` é o do sorteio. A fonte `skip`
 * fica de fora (`NONE`: nenhuma): a que quem chama trata por outro caminho (o sol das nuvens).
 */
fn medium_light_choose(p: vec3f, dir: vec3f, phase: MediumPhase, used: u32, turn: vec2f, side: u32, seed: u32,
    skip: u32) -> MediumLightSample {
    let none = MediumLightSample(NONE, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 0.0);
    let count = medium_light_count(used);
    if (count == 0u) { return none; }
    var choice = light_choice_begin(seed, count);
    for (var k = 0u; k < RAY_LIGHT_CANDIDATES; k++) {
        let i = light_choice_candidate(&choice, k);
        light_choice_offer(&choice, i, luminance(medium_light_phased(i, p, dir, phase, turn, side, skip)));
    }
    let scale = light_choice_scale(choice);
    if (scale <= 0.0) { return none; }
    var s = medium_light_sample(choice.light, p, dir, phase, turn, side, skip);
    s.radiance *= scale;
    return s;
}
