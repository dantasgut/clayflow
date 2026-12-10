// A fonte de uma luz (spec 042, R1 e R2): tudo o que depende da forma dela num lugar só — a luz que chega pelo centro
// (`light_incoming`), a amostra de um ponto da fonte (`light_source_point`), o ângulo sólido dela vista de um ponto
// (`light_source_solid_angle`), a interseção de um raio com ela (`light_source_hit`) e as fontes que um raio vê
// (`light_sources_seen`). `Light.source` =
// `[a, b, forma, marcas]`: a medida `a` (o raio angular do disco da direcional, rad; o raio da pontual e da de foco, m;
// a meia largura ou o raio da de área), a meia altura `b` do retângulo, a forma e as marcas (o bit 0: visível aos raios;
// do bit 8 para cima, o canal da sombra de área + 1). Forma nova = um ramo aqui. O espelho f64 é
// `elements/scene/reference/lightSource.ts`.
// Requer: PI, TAU, basis, sampling, Light.

const LIGHT_SHAPE_NONE: u32 = 0u;
const LIGHT_SHAPE_DISC: u32 = 1u;
const LIGHT_SHAPE_RECT: u32 = 2u;
const LIGHT_SHAPE_SPHERE: u32 = 3u;

/**
 * O ângulo sólido (sr) a partir do qual a fonte de área, vista de um ponto, é larga (um disco de 3° de raio): a
 * penumbra dela pede vários pontos da fonte e aguenta o filtro em meia resolução. Abaixo, a sombra é nítida — um raio
 * por ponto a um ponto sorteado da fonte, em resolução cheia.
 */
const LIGHT_SOURCE_WIDE: f32 = 0.01;

/** A forma da fonte. */
fn light_source_shape(light: Light) -> u32 {
    return u32(light.source.z);
}

/** A fonte aparece aos raios que a atingem. */
fn light_source_visible(light: Light) -> bool {
    return (u32(light.source.w) & 1u) != 0u;
}

/** A direcional nasce dentro da cena (a luz de estúdio): não atravessa a atmosfera nem as nuvens. */
fn light_source_local(light: Light) -> bool {
    return (u32(light.source.w) & 2u) != 0u;
}

/** O canal da sombra de área da luz + 1 (0: sem sombra de área). */
fn light_source_shadow_channel(light: Light) -> u32 {
    return u32(light.source.w) >> 8u;
}

/** O tamanho da fonte para a penumbra: o raio angular (direcional) ou o raio em metros (as locais). */
fn light_source_size(light: Light) -> f32 {
    return light.source.x;
}

/**
 * A área que a fonte de área mostra a quem a vê de frente (m²): a do retângulo, a do disco, e a do círculo máximo da
 * esfera (que mostra a mesma área de qualquer lado).
 */
fn light_source_area(light: Light) -> f32 {
    let shape = light_source_shape(light);
    if (shape == LIGHT_SHAPE_RECT) { return 4.0 * light.source.x * light.source.y; }
    return PI * light.source.x * light.source.x;
}

/**
 * A fonte cuja luz nas superfícies perto dela entra na luz rebatida por pontos de luz refletida (spec 042,
 * `emitters_build.wgsl`): a local com sombra cuja luz num ponto é a do centro dela — a pontual, a de foco e a de área
 * esférica. A de área em retângulo ou disco, vista de perto, não é a do centro; sem sombra, a luz passa do primeiro
 * acerto, que é onde os pontos ficam.
 */
fn light_source_reflects(light: Light) -> bool {
    if (light.castShadow == 0u) { return false; }
    return light.kind == 1u || light.kind == 2u || (light.kind == 3u && light_source_shape(light) == LIGHT_SHAPE_SPHERE);
}

/**
 * A parte da luz direta da fonte `light` num ponto a `dist` do centro dela que cabe ao raio que o atingiu, quando a
 * origem do raio junta os pontos de luz refletida (`reach`: a distância do acerto à origem e o cosseno do raio com a
 * normal dela; x ≤ 0: a origem não junta, o raio leva tudo). O resto é dos pontos — a mesma conta de
 * `emitter_sampled_weight` com a área π · dist² da mancha que a fonte ilumina de perto: a mancha pequena vista da origem
 * fica com os pontos (o raio só a acha por acaso), a larga com o raio.
 */
fn light_source_ray_part(light: Light, dist: f32, reach: vec2f) -> f32 {
    if (reach.x <= 0.0 || !light_source_reflects(light)) { return 1.0; }
    let lit = dist * dist * max(reach.y, 0.0);
    return lit / max(reach.x * reach.x + lit, 1e-12);
}

struct LightIncoming {
    l: vec3f,
    radiance: vec3f,
    dist: f32,
}

/** A queda com a distância `dist` de uma luz local de alcance `range` (0: sem alcance): a janela `(1 − (d/r)⁴)²`. */
fn light_source_window(range: f32, dist: f32) -> f32 {
    let ratio = dist / max(range, 1e-6);
    let fade = clamp(1.0 - ratio * ratio * ratio * ratio, 0.0, 1.0);
    return select(1.0, fade * fade, range > 0.0);
}

/** A transição entre os cones da de foco para a direção `l` (do ponto para a luz). */
fn light_source_cone(light: Light, l: vec3f) -> f32 {
    let cos_in = cos(light.cones.x);
    let cos_out = cos(light.cones.y);
    let t = clamp((dot(-l, normalize(light.direction.xyz)) - cos_out) / max(cos_in - cos_out, 1e-4), 0.0, 1.0);
    return t * t;
}

/**
 * A luz que chega de uma fonte a um ponto, pelo centro dela (spec 011): a direção para a luz, a radiância e a distância
 * (`1e30` na direcional). A direcional sem queda (lux); a pontual e a de foco (candela) pelo inverso do quadrado com a
 * janela suave até o alcance; a de foco com a transição em cosseno entre os cones. A de área (cd/m²): a intensidade
 * luminosa da fonte vista do ponto (a luminância pela área e, no disco e no retângulo, pelo cosseno com a normal deles;
 * zero atrás), pelo inverso do quadrado. Radiância 0 fora do alcance.
 */
fn light_incoming(light: Light, p: vec3f) -> LightIncoming {
    var l = -light.direction.xyz;
    var radiance = light.color.rgb * light.intensity;
    var dist = 1e30;
    if (light.kind != 0u) {
        let d = light.position.xyz - p;
        let dist2 = max(dot(d, d), 1e-8);
        dist = sqrt(dist2);
        if (light.range > 0.0 && dist >= light.range) { return LightIncoming(vec3f(0.0, 1.0, 0.0), vec3f(0.0), dist); }
        l = d / dist;
        radiance = radiance * light_source_window(light.range, dist) / dist2;
        if (light.kind == 2u) { radiance = radiance * light_source_cone(light, l); }
        if (light.kind == 3u) {
            let facing = select(max(dot(-l, normalize(light.direction.xyz)), 0.0), 1.0,
                light_source_shape(light) == LIGHT_SHAPE_SPHERE);
            radiance = radiance * light_source_area(light) * facing;
        }
    }
    return LightIncoming(normalize(l), radiance, dist);
}

/**
 * A luz que chega de um ponto da fonte, o da amostra `u` (em [0, 1)²): a direção para ele, a distância até ele e a
 * radiância que essa amostra representa — a média sobre as amostras é a luz da fonte inteira, e o raio de sombra até
 * a distância dada responde se aquele ponto da fonte se vê. A fonte sem área devolve `light_incoming`.
 * Disco e retângulo de área: um ponto uniforme na área, com `luminância · área · cos(na fonte) / dist²`. Esfera (a de
 * área, a pontual e a de foco com raio) e o disco da direcional: uma direção uniforme no cone que a fonte ocupa, com a
 * luz do centro (a irradiância de uma esfera não muda com o ponto dela que se vê).
 */
fn light_source_point(light: Light, p: vec3f, u: vec2f) -> LightIncoming {
    let shape = light_source_shape(light);
    let centre = light_incoming(light, p);
    if (shape == LIGHT_SHAPE_NONE || light.source.x <= 0.0) { return centre; }
    if (light.kind == 0u) {
        return LightIncoming(basis_duff(centre.l) * sample_cone(u, cos(light.source.x)), centre.radiance, centre.dist);
    }
    if (shape == LIGHT_SHAPE_SPHERE) {
        let r = light.source.x;
        let d = centre.dist;
        // Dentro da esfera, ela ocupa todas as direções.
        let cos_max = select(-1.0, sqrt(max(1.0 - r * r / (d * d), 0.0)), d > r);
        let l = basis_duff(centre.l) * sample_cone(u, cos_max);
        let b = d * dot(centre.l, l);
        let root = sqrt(max(b * b - (d * d - r * r), 0.0));
        var radiance = centre.radiance;
        if (light.kind == 3u) {
            // A de área: a luminância vezes o ângulo sólido do cone (o cosseno na superfície é de quem a recebe).
            let window = light_source_window(light.range, d);
            radiance = light.color.rgb * light.intensity * window * TAU * (1.0 - cos_max);
        }
        return LightIncoming(l, radiance, select(b + root, b - root, d > r));
    }
    let n = normalize(light.direction.xyz);
    let ax = light.axis.xyz;
    let up = cross(n, ax);
    var q = (2.0 * u - 1.0) * light.source.xy;
    if (shape == LIGHT_SHAPE_DISC) {
        let rho = light.source.x * sqrt(u.x);
        q = rho * vec2f(cos(TAU * u.y), sin(TAU * u.y));
    }
    let to = light.position.xyz + ax * q.x + up * q.y - p;
    let dist2 = max(dot(to, to), 1e-8);
    let dist = sqrt(dist2);
    let l = to / dist;
    if (light.range > 0.0 && dist >= light.range) { return LightIncoming(l, vec3f(0.0), dist); }
    let facing = max(dot(-l, n), 0.0);
    let radiance = light.color.rgb * light.intensity * light_source_window(light.range, dist)
        * light_source_area(light) * facing / dist2;
    return LightIncoming(l, radiance, dist);
}

/**
 * O ângulo sólido que a fonte ocupa vista de `p` (sr): 0 sem área; o cone do disco da direcional e da esfera; no
 * disco e no retângulo de área, a área projetada sobre a distância ao quadrado (exato longe; o limite é o hemisfério).
 */
fn light_source_solid_angle(light: Light, p: vec3f) -> f32 {
    let shape = light_source_shape(light);
    if (shape == LIGHT_SHAPE_NONE || light.source.x <= 0.0) { return 0.0; }
    if (light.kind == 0u) { return TAU * (1.0 - cos(light.source.x)); }
    let d = light.position.xyz - p;
    let dist2 = max(dot(d, d), 1e-8);
    if (shape == LIGHT_SHAPE_SPHERE) {
        let r2 = light.source.x * light.source.x;
        if (dist2 <= r2) { return 2.0 * TAU; }
        return TAU * (1.0 - sqrt(1.0 - r2 / dist2));
    }
    let facing = max(dot(-d, normalize(light.direction.xyz)), 0.0) / sqrt(dist2);
    return min(light_source_area(light) * facing / dist2, TAU);
}

/**
 * A distância ao longo do raio `(o, d)` (unitário) até a fonte, antes de `tmax`; negativa quando não a atinge. Disco e
 * retângulo de área só pelo lado que emite; a direcional com disco a qualquer distância (`tmax` não a tapa: o resultado
 * é `1e30`); a fonte sem área nunca.
 */
fn light_source_hit(light: Light, o: vec3f, d: vec3f, tmax: f32) -> f32 {
    let shape = light_source_shape(light);
    if (shape == LIGHT_SHAPE_NONE || light.source.x <= 0.0) { return -1.0; }
    if (light.kind == 0u) {
        return select(-1.0, 1e30, dot(d, -normalize(light.direction.xyz)) >= cos(light.source.x));
    }
    if (shape == LIGHT_SHAPE_SPHERE) {
        let to = light.position.xyz - o;
        let b = dot(to, d);
        let disc = b * b - (dot(to, to) - light.source.x * light.source.x);
        if (disc < 0.0) { return -1.0; }
        let root = sqrt(disc);
        let t = select(b + root, b - root, b - root > 1e-4);
        return select(-1.0, t, t > 1e-4 && t < tmax);
    }
    let n = normalize(light.direction.xyz);
    let facing = dot(d, n);
    if (facing >= -1e-4) { return -1.0; }
    let t = dot(light.position.xyz - o, n) / facing;
    if (t <= 1e-4 || t >= tmax) { return -1.0; }
    let q = o + d * t - light.position.xyz;
    let ax = normalize(light.axis.xyz - n * dot(n, light.axis.xyz));
    let x = dot(q, ax);
    let y = dot(q, cross(n, ax));
    if (shape == LIGHT_SHAPE_RECT) { return select(-1.0, t, abs(x) <= light.source.x && abs(y) <= light.source.y); }
    return select(-1.0, t, x * x + y * y <= light.source.x * light.source.x);
}

/** A luminância que a fonte de área emite (cd/m²), a que um raio que a atinge recebe. */
fn light_source_luminance(light: Light) -> vec3f {
    return light.color.rgb * light.intensity;
}

/**
 * O ângulo sólido (sr) do lobo especular GGX de α `alpha` (ao longo da tangente e da bitangente) refletido para quem vê
 * com o cosseno `nv` contra a normal do lobo (spec 042, R5): o inverso do pico da densidade das direções refletidas,
 * 4π · αx · αy · n·v, limitado ao hemisfério. O espelho f64 é `lighting/reference/lightDirect.ts`.
 */
fn light_lobe_solid_angle(alpha: vec2f, nv: f32) -> f32 {
    return min(4.0 * PI * max(alpha.x, 0.0) * max(alpha.y, 0.0) * max(nv, 0.0), TAU);
}

/**
 * O peso da amostragem da fonte na luz direta de um nó (spec 042, R5): a luz de uma fonte que ocupa `source` sr vista do
 * nó, com o lobo de `lobe` sr, é a soma da estimativa que amostra a fonte, com este peso, e da do ramo seguido que a
 * atinge, com o que falta para 1 — Ω_lobo / (Ω_lobo + Ω_fonte). O lobo delta (0) é todo do ramo; a fonte sem tamanho,
 * toda da amostragem. Sem sorteio.
 */
fn light_source_weight(source: f32, lobe: f32) -> f32 {
    let total = max(source, 0.0) + max(lobe, 0.0);
    if (total <= 0.0) { return 1.0; }
    return max(lobe, 0.0) / total;
}

/** Teto de slots do pool percorridos por raio em `light_sources_seen` (o laço tem teto constante). */
const LIGHT_SOURCES_SEEN_LIMIT: u32 = 256u;

/**
 * A luminância das fontes com tamanho visíveis aos raios (as de área; a pontual e a de foco com raio) que o trecho
 * `(o, d)` (unitário) atinge antes de `tmax`, entre os `count` primeiros slots do pool (spec 042, G3 e G4): a fonte vista
 * por um raio — de frente, no disco e no retângulo; a
 * fonte não é geometria e não tapa o que está atrás dela, e quem chama limita `tmax` ao acerto do raio (a geometria tapa
 * a fonte). A direcional com disco (o sol) não entra aqui: quem traça a soma no escape, com o meio até ela. `lobe`: o
 * ângulo sólido do lobo do nó de onde o trecho saiu (0: a câmera, o espelho, a interface lisa) — cada fonte entra com o
 * peso do ramo, 1 − `light_source_weight`, e o resto dela é da amostragem feita naquele nó.
 */
fn light_sources_seen(o: vec3f, d: vec3f, tmax: f32, count: u32, lobe: f32) -> vec3f {
    var sum = vec3f(0.0);
    let n = min(count, arrayLength(&lights));
    for (var i = 0u; i < LIGHT_SOURCES_SEEN_LIMIT; i++) {
        if (i >= n) { break; }
        let light = lights[i];
        if (light.kind == 0u || !light_source_visible(light)) { continue; }
        if (light_source_hit(light, o, d, tmax) < 0.0) { continue; }
        let branch = 1.0 - light_source_weight(light_source_solid_angle(light, o), lobe);
        if (light.kind == 3u) {
            sum += light_source_luminance(light) * branch;
        } else {
            // A pontual e a de foco com raio: a esfera de intensidade I (cd) tem a luminância I / (π r²); a de foco,
            // com a transição dos cones na direção de quem a vê.
            var seen = light.color.rgb * light.intensity / (PI * light.source.x * light.source.x);
            if (light.kind == 2u) { seen *= light_source_cone(light, d); }
            sum += seen * branch;
        }
    }
    return sum;
}
