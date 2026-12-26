// Luz direta num ponto atingido por um raio (spec 033 R2, comum na spec 034): a luz que chega de cada fonte do pool
// — pela área dela (spec 042: `light_source_point`, um ponto da fonte por amostra, com o raio de sombra até ele; a de
// área larga, num ponto que pesa no pixel, com `RAY_SOURCE_SAMPLES` amostras, uma por célula de uma grade 2 × 2 da
// fonte: `ray_light_samples`) —, o meio que ela atravessa (`light_transmission`: a atmosfera para o sol, a água) e a sombra pela
// estrutura de raios (não pelo mapa de sombra: o ponto pode estar fora da vista). Até `RAY_EXACT_LIGHTS` luzes, todas;
// acima — e no ponto que é uma amostra entre muitas somadas no tempo —, uma escolhida pela regra comum (`light_choose`),
// com o peso da resposta sem sombra. Os slots liberados do pool `Light` são
// zerados (intensidade 0): sem o bitset de vivos, uma ligação de storage a menos. Quem consome: a iluminação global e a
// refração, cada uma com a contagem de slots usados do pool que escreve no próprio uniform. `ray_direct_marked` dá
// também a luz que raios de sombra acharam tapada por uma instância que se moveu desde o quadro anterior (a sombra pode
// mudar sem que nada mude no ponto: quem guarda histórico — o filtro da refração — encurta-o na medida dessa luz).
// Requer: NONE, closure, closure_eval, ray_scene, ray_bvh_read, lights, LIGHT_LIMIT, light_incoming,
// light_source_point, light_transmission, light_choose.

/** Amostras de uma fonte de área por acerto (uma por célula de uma grade 2 × 2 dela). */
const RAY_SOURCE_SAMPLES: u32 = 4u;
/** A fração do pixel que o ponto carrega a partir da qual a fonte larga leva a grade; abaixo, um ponto sorteado. */
const RAY_SOURCE_SHARE: f32 = 0.25;

/**
 * Amostras da fonte `light` no ponto `p`, que carrega a fração `share` do pixel de quem traça: as da grade na de área
 * larga vista de `p` (`LIGHT_SOURCE_WIDE`) quando o ponto pesa no pixel; uma nas outras (o ponto delas, ou o do cone do disco) — os raios de
 * sombra na proporção do que mudam na imagem. Com uma amostra, a média dos quadros segue a fração da fonte que se vê.
 */
fn ray_light_samples(light: Light, p: vec3f, share: f32) -> u32 {
    if (light.kind != 3u || light_source_shape(light) == LIGHT_SHAPE_NONE || light.source.x <= 0.0) { return 1u; }
    if (share < RAY_SOURCE_SHARE || light_source_solid_angle(light, p) < LIGHT_SOURCE_WIDE) { return 1u; }
    return RAY_SOURCE_SAMPLES;
}

/**
 * Resposta do fechamento à luz `i` no ponto (rgb), sem a sombra (`shadow = false`) ou com ela; no w, quando o raio de
 * sombra parou numa instância que se moveu, a luminância da resposta que ela tapa (o primeiro bloqueio achado: com outro
 * bloqueio parado, a luz segue tapada quando ela se move, e a marca não faz falta). A marca mede a mudança pela luz
 * tapada, não pela que sobra: a sombra que passa num ponto também iluminado por outro caminho muda o pixel na medida da
 * luz que ela tira. A fonte é amostrada pela área (`seed` dá o deslocamento das amostras): a média das amostras, cada
 * uma com o raio de sombra até o ponto dela. `share` é a fração do pixel que o ponto carrega (`ray_light_samples`).
 * `reach`: quando a origem do raio que atingiu o ponto junta os pontos de luz refletida, a distância do acerto e o
 * cosseno na origem — o raio leva só a parte da luz da fonte que não cabe aos pontos (`light_source_ray_part`); x ≤ 0
 * fora disso.
 */
fn ray_light_response(c: Closure, i: u32, p: vec3f, n: vec3f, v: vec3f, shadow: bool, seed: u32, share: f32,
    reach: vec2f) -> vec4f {
    let light = lights[i];
    let part = light_source_ray_part(light, length(light.position.xyz - p), reach);
    if (part <= 0.0) { return vec4f(0.0); }
    let samples = ray_light_samples(light, p, share);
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
    return sum * (part / f32(samples));
}

/**
 * Luz direta refletida para `v` pelas `used` primeiras posições do pool de luzes, com sombra; `share` é a fração do
 * pixel que o ponto carrega (`ray_light_samples`). O ponto que é uma amostra entre muitas somadas no tempo (`share` 0:
 * o raio de uma sonda) escolhe uma fonte em vez de somar todas (`ray_direct_chosen`). `reach`: a parte do raio quando a
 * origem dele junta os pontos de luz refletida (`ray_light_response`).
 */
fn ray_direct(c: Closure, p: vec3f, n: vec3f, v: vec3f, used: u32, seed: u32, share: f32, reach: vec2f) -> vec3f {
    let count = min(min(used, arrayLength(&lights)), LIGHT_LIMIT);
    if (share <= 0.0 && count > 1u) {
        return ray_direct_with_caustics(ray_direct_chosen(c, p, n, v, count, seed, share, reach), c, p, n, v).xyz;
    }
    return ray_direct_marked(c, p, n, v, used, seed, share, reach).xyz;
}

/**
 * A luz direta (rgb) e, no w, a luminância da luz tapada por instâncias que se moveram; `share` é a fração do pixel
 * que o ponto carrega.
 */
fn ray_direct_marked(c: Closure, p: vec3f, n: vec3f, v: vec3f, used: u32, seed: u32, share: f32,
    reach: vec2f) -> vec4f {
    // A luz das fontes mais a que chegou por caminhos especulares (as cáusticas, spec 034 T067c).
    return ray_direct_with_caustics(ray_direct_lights(c, p, n, v, used, seed, share, reach), c, p, n, v);
}

/**
 * A luz das fontes `direct` (rgb; o w fica) mais a das cáusticas no ponto. A das cáusticas tem sinal: sob a água ela
 * retira a direta em linha reta e repõe a dos fótons, e as duas parcelas chegam ao ponto por depósitos separados — numa
 * superfície menor que a célula em que caíram (um seixo, a esfera de uma partícula de espuma) o ponto lê a retirada sem
 * a reposição, e a soma saía negativa (a radiância negativa virava pixel sem valor no traçado da refração: as gotas
 * pretas e os blocos brancos da água com pedras copiadas dentro, spec 050). A luz que chega a um ponto não é negativa:
 * a soma tem o piso em zero.
 */
fn ray_direct_with_caustics(direct: vec4f, c: Closure, p: vec3f, n: vec3f, v: vec3f) -> vec4f {
    return vec4f(max(direct.xyz + scene_caustic_lighting(c, p, n, v), vec3f(0.0)), direct.w);
}

/** A luz direta das fontes do pool (rgb) e, no w, a luminância da luz tapada por instâncias que se moveram. */
fn ray_direct_lights(c: Closure, p: vec3f, n: vec3f, v: vec3f, used: u32, seed: u32, share: f32,
    reach: vec2f) -> vec4f {
    // Os slots usados do pool (não a capacidade do buffer, que tem a folga do crescimento).
    let count = min(min(used, arrayLength(&lights)), LIGHT_LIMIT);
    if (count <= RAY_EXACT_LIGHTS) {
        var sum = vec4f(0.0);
        for (var i = 0u; i < count; i++) {
            let r = ray_light_response(c, i, p, n, v, true, seed, share, reach);
            sum += r;
        }
        return sum;
    }
    return ray_direct_chosen(c, p, n, v, count, seed, share, reach);
}

/**
 * Uma fonte escolhida entre as `count` pela regra comum (`light_choose`; o peso é a luminância da resposta sem sombra),
 * com um raio de sombra, sem viés. Com tantas fontes quantas candidatas, ou menos, todas se oferecem uma vez (a escolha
 * na proporção exata do peso).
 */
fn ray_direct_chosen(c: Closure, p: vec3f, n: vec3f, v: vec3f, count: u32, seed: u32, share: f32,
    reach: vec2f) -> vec4f {
    var choice = light_choice_begin(seed, count);
    let every = count <= RAY_LIGHT_CANDIDATES;
    for (var k = 0u; k < RAY_LIGHT_CANDIDATES; k++) {
        if (every && k >= count) { break; }
        var i = k;
        if (!every) { i = light_choice_candidate(&choice, k); }
        light_choice_offer(&choice, i, luminance(ray_light_response(c, i, p, n, v, false, seed, share, reach).xyz));
    }
    var scale = light_choice_scale(choice);
    if (every) { scale = light_choice_scale_every(choice); }
    if (scale <= 0.0) { return vec4f(0.0); }
    // As mesmas amostras da fonte do peso (a semente é a do ponto): a razão entre a resposta com sombra e o peso só
    // leva a sombra.
    return ray_light_response(c, choice.light, p, n, v, true, seed, share, reach) * scale;
}
