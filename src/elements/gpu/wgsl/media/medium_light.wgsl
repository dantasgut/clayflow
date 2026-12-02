// A luz das fontes num ponto de um meio participante (spec 042, R11), num lugar só: a luz de cada fonte pela fase do
// meio — a fonte sem área pelo ponto dela, a de área pela média de pontos da área (R3) —, a escolha entre muitas fontes
// pela regra comum (R8, `light_choose`), o meio que a luz atravessa até o ponto (`light_transmission`) e a sombra. A
// sombra é de quem inclui o módulo, que define `fn medium_light_visibility(i: u32, p: vec3f, l: vec3f, dist: f32) ->
// vec3f` (a fração da luz da fonte `i` que chega a `p` vindo da direção `l`, à distância `dist`): por raio na
// estrutura de raios, pelo mapa de sombra, ou atravessando a borda de um meio.
// Requer: lights, LIGHT_LIMIT, light_incoming, medium_phase, light_choose, color, light_transmission,
// medium_light_visibility.

/** Lado máximo da grade de pontos de uma fonte de área. */
const MEDIUM_LIGHT_SIDE: u32 = 4u;

/**
 * A luz da fonte `i` que chega a `p` e o meio de fase `phase` espalha para quem vê na direção `dir` (do observador para
 * o ponto), sem a sombra: a fonte sem área pelo ponto dela; a de área, a média de `side`² pontos da grade dela,
 * deslocada de `turn`. Com `local_only`, a direcional não conta.
 */
fn medium_light_phased(i: u32, p: vec3f, dir: vec3f, phase: MediumPhase, turn: vec2f, side: u32,
    local_only: bool) -> vec3f {
    let light = lights[i];
    if (local_only && light.kind == 0u) { return vec3f(0.0); }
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

/** A luz da fonte `i` espalhada em `p`, com a sombra de quem inclui o módulo e o meio até o ponto. */
fn medium_light_from(i: u32, p: vec3f, dir: vec3f, phase: MediumPhase, turn: vec2f, side: u32,
    local_only: bool) -> vec3f {
    let phased = medium_light_phased(i, p, dir, phase, turn, side, local_only);
    if (all(phased <= vec3f(0.0))) { return vec3f(0.0); }
    let inc = light_incoming(lights[i], p);
    return phased * medium_light_visibility(i, p, inc.l, inc.dist) * light_transmission(i, p);
}

/**
 * A luz das `used` primeiras fontes do pool espalhada em `p` para quem vê na direção `dir`: até `exact` fontes, todas;
 * acima, uma escolhida pela luz sem sombra (`light_choose`). `turn` desloca os pontos das fontes de área (`side`² por
 * fonte) e `seed` é o do sorteio da escolha. Com `local_only`, só as fontes locais (quem inclui trata as direcionais
 * por outro caminho: o sol das nuvens).
 */
fn medium_light(p: vec3f, dir: vec3f, phase: MediumPhase, used: u32, exact: u32, turn: vec2f, side: u32,
    seed: u32, local_only: bool) -> vec3f {
    let count = min(min(used, arrayLength(&lights)), LIGHT_LIMIT);
    if (count == 0u) { return vec3f(0.0); }
    if (count <= exact) {
        var sum = vec3f(0.0);
        for (var i = 0u; i < count; i++) { sum += medium_light_from(i, p, dir, phase, turn, side, local_only); }
        return sum;
    }
    var choice = light_choice_begin(seed, count);
    for (var k = 0u; k < RAY_LIGHT_CANDIDATES; k++) {
        let i = light_choice_candidate(&choice, k);
        light_choice_offer(&choice, i, luminance(medium_light_phased(i, p, dir, phase, turn, side, local_only)));
    }
    let scale = light_choice_scale(choice);
    if (scale <= 0.0) { return vec3f(0.0); }
    return medium_light_from(choice.light, p, dir, phase, turn, side, local_only) * scale;
}
