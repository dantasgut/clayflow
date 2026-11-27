// Luz direta num ponto atingido por um raio (spec 033 R2, comum na spec 034): a luz que chega de cada fonte do pool
// — pela área dela (spec 042: `light_source_point`, um ponto da fonte por amostra, com o raio de sombra até ele; a de
// área com `RAY_SOURCE_SAMPLES` amostras, uma por célula de uma grade 2 × 2 da fonte) —, o meio que ela atravessa (`light_transmission`: a atmosfera para o sol, a água) e a sombra pela
// estrutura de raios (não pelo mapa de sombra: o ponto pode estar fora da vista). Até `RAY_EXACT_LIGHTS` luzes, todas;
// acima, uma escolhida entre `RAY_LIGHT_CANDIDATES` candidatas pelo peso da resposta sem sombra (amostragem por
// importância reamostrada) — custo fixo com qualquer número de luzes, sem viés. Os slots liberados do pool `Light` são
// zerados (intensidade 0): sem o bitset de vivos, uma ligação de storage a menos. Quem consome: a iluminação global e a
// refração, cada uma com a contagem de slots usados do pool que escreve no próprio uniform. `ray_direct_marked` dá
// também a luz que raios de sombra acharam tapada por uma instância que se moveu desde o quadro anterior (a sombra pode
// mudar sem que nada mude no ponto: quem guarda histórico — o filtro da refração — encurta-o na medida dessa luz).
// Requer: NONE, closure, closure_eval, ray_scene, ray_bvh_read, lights, LIGHT_LIMIT, light_incoming,
// light_source_point, light_transmission.

const RAY_EXACT_LIGHTS: u32 = 8u;
const RAY_LIGHT_CANDIDATES: u32 = 8u;
/** Amostras de uma fonte de área por acerto (uma por célula de uma grade 2 × 2 dela). */
const RAY_SOURCE_SAMPLES: u32 = 4u;

/** Amostras da fonte `light` por acerto: as da grade na de área; uma nas outras (o ponto delas, ou o do cone do disco). */
fn ray_light_samples(light: Light) -> u32 {
    return select(1u, RAY_SOURCE_SAMPLES,
        light.kind == 3u && light_source_shape(light) != LIGHT_SHAPE_NONE && light.source.x > 0.0);
}

/**
 * Resposta do fechamento à luz `i` no ponto (rgb), sem a sombra (`shadow = false`) ou com ela; no w, quando o raio de
 * sombra parou numa instância que se moveu, a luminância da resposta que ela tapa (o primeiro bloqueio achado: com outro
 * bloqueio parado, a luz segue tapada quando ela se move, e a marca não faz falta). A marca mede a mudança pela luz
 * tapada, não pela que sobra: a sombra que passa num ponto também iluminado por outro caminho muda o pixel na medida da
 * luz que ela tira. A fonte é amostrada pela área (`seed` dá o deslocamento das amostras): a média das amostras, cada
 * uma com o raio de sombra até o ponto dela.
 */
fn ray_light_response(c: Closure, i: u32, p: vec3f, n: vec3f, v: vec3f, shadow: bool, seed: u32) -> vec4f {
    let light = lights[i];
    let samples = ray_light_samples(light);
    let h = pcg_hash(seed ^ (i * 0x9E3779B9u));
    let turn = vec2f(f32(h & 0xFFFFu), f32(h >> 16u)) / 65536.0;
    let transmission = light_transmission(i, p);
    let back_lobes = c.translucent_weight > 0.0;
    var sum = vec4f(0.0);
    for (var k = 0u; k < RAY_SOURCE_SAMPLES; k++) {
        if (k >= samples) { break; }
        let u = select(turn, (vec2f(f32(k & 1u), f32(k >> 1u)) + turn) * 0.5, samples > 1u);
        let inc = light_source_point(light, p, u);
        // A luz de trás conta para o lobo que a recebe (o translúcido da parede fina); o raio de sombra parte do lado de
        // onde ela chega.
        let front = dot(n, inc.l) > 0.0;
        if (all(inc.radiance <= vec3f(0.0)) || (!front && !back_lobes)) { continue; }
        let response = closure_eval(c, n, v, inc.l, inc.radiance * transmission);
        // A luz declarada sem sombra não a tem aqui também (spec 042, T084: o desenho já não a tinha).
        if (shadow && light.castShadow != 0u) {
            let side = select(-n, n, front);
            let blocker = ray_scene_trace(p + side * 1e-3, inc.l, min(inc.dist, 1e6) * 0.999, true, NONE).instance;
            if (blocker != NONE) {
                let moved = ray_instance_moved_at(ray_scene_info.instanceFirst + blocker * RAY_INSTANCE_WORDS);
                sum.w += select(0.0, luminance(response), moved);
                continue;
            }
        }
        sum += vec4f(response, 0.0);
    }
    return sum / f32(samples);
}

/** Luz direta refletida para `v` pelas `used` primeiras posições do pool de luzes, com sombra. */
fn ray_direct(c: Closure, p: vec3f, n: vec3f, v: vec3f, used: u32, seed: u32) -> vec3f {
    return ray_direct_marked(c, p, n, v, used, seed).xyz;
}

/** A luz direta (rgb) e, no w, a luminância da luz tapada por instâncias que se moveram. */
fn ray_direct_marked(c: Closure, p: vec3f, n: vec3f, v: vec3f, used: u32, seed: u32) -> vec4f {
    // A luz das fontes mais a que chegou por caminhos especulares (as cáusticas, spec 034 T067c).
    return ray_direct_lights(c, p, n, v, used, seed) + vec4f(scene_caustic_lighting(c, p, n, v), 0.0);
}

/** A luz direta das fontes do pool (rgb) e, no w, a luminância da luz tapada por instâncias que se moveram. */
fn ray_direct_lights(c: Closure, p: vec3f, n: vec3f, v: vec3f, used: u32, seed: u32) -> vec4f {
    // Os slots usados do pool (não a capacidade do buffer, que tem a folga do crescimento).
    let count = min(min(used, arrayLength(&lights)), LIGHT_LIMIT);
    if (count <= RAY_EXACT_LIGHTS) {
        var sum = vec4f(0.0);
        for (var i = 0u; i < count; i++) {
            let r = ray_light_response(c, i, p, n, v, true, seed);
            sum += r;
        }
        return sum;
    }
    // Reamostragem: candidatas uniformes nos slots, peso = luminância da resposta sem sombra.
    var chosen = NONE;
    var chosen_w = 0.0;
    var total = 0.0;
    var h = pcg_hash(seed);
    for (var k = 0u; k < RAY_LIGHT_CANDIDATES; k++) {
        h = pcg_hash(h + k);
        let i = h % count;
        let w = luminance(ray_light_response(c, i, p, n, v, false, seed).xyz) * f32(count);
        total += w;
        h = pcg_hash(h);
        if (w > 0.0 && f32(h & 0xFFFFu) / 65536.0 * total < w) {
            chosen = i;
            chosen_w = w / f32(count);
        }
    }
    if (chosen == NONE || chosen_w <= 0.0) { return vec4f(0.0); }
    // As mesmas amostras da fonte do peso (a semente é a do ponto): a razão entre a resposta com sombra e o peso só
    // leva a sombra.
    let r = ray_light_response(c, chosen, p, n, v, true, seed);
    return r / chosen_w * (total / f32(RAY_LIGHT_CANDIDATES));
}
