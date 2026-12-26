// As peças do caminho traçado da refração (spec 034, R1, T044) — o nó de um acerto pelos fechamentos já avaliados
// (`refraction_node_at`), a interface, os ramos, a parede fina, a luz no opaco —, seguidas em ondas por `refraction_wave`
// (spec 039: o material avaliado fora do traçado). Uma amostra do raio de um pixel: o raio da câmera, a partir do plano próximo como o raster, parte da pilha de meios da câmera (`refraction_frame`). Na
// primeira interface os dois lobos são traçados — a reflexão e a transmissão, cada uma com o Fresnel por canal; com
// dispersão, a transmissão é um caminho por canal, com o índice do canal em toda interface seguinte. Na segunda
// interface de cada um os dois lobos de novo (`refraction_path_split`: a reflexão interna de 4 % entra em toda amostra
// com o peso dela, não numa a cada 25 — o histórico vê a mudança dela no quadro em que acontece), e um caminho por
// canal se a dispersão começa nela. Nas seguintes um lobo: o raro é olhado antes e, se termina no acerto seguinte, entra
// com o peso exato e o caminho segue pelo outro (T065i: sem os vagalumes da roleta); senão a roleta de Fresnel (sem
// viés: o acúmulo converge); onde
// a dispersão começa e a roleta escolhe a transmissão, um caminho por canal dali em diante (T065g: o vidro meio dentro
// da água; sortear o canal com o triplo do peso somava 2 ao ruído relativo). Cada trecho é absorvido no meio corrente
// (Beer–Lambert). No acerto opaco: a emissão, a luz direta com raio de sombra (`ray_direct`) e a luz rebatida da cena
// (`scene_indirect_lighting`: as sondas da GI) ou, sem ela, a luz ambiente sem oclusão (`scene_ambient_lighting`: o
// hemisfério, o céu); no escape, o ambiente (`scene_environment`). Depois de
// `max_interfaces` interfaces (ou de um meio além do teto da pilha) o caminho termina na estimativa da luz que chega ao
// ponto de todas as direções (`scene_ambient`: as sondas da luz global, o hemisfério) — a energia não some na reflexão
// interna total, ela segue presa na lâmina e sai por outro ponto, numa direção que o teto não deixa seguir; preto ali era
// a meia gota escura no vidro molhado visto de lado (T066d). A luminância dessa energia sai à parte (`truncated`). O fechamento com transmissão parcial é dielétrico com a probabilidade do peso dela,
// opaco no resto. A parede fina (`closure_thin_walled`) não muda a pilha: reflete com 2R/(1 + R) ou atravessa sem
// desviar. Com a normal do material, as interfaces refletem e refratam por ela (`refraction_shading_normal`); a
// geométrica decide o lado e a pilha. Sai também o ponto em que termina o caminho que mais contribui para a cor, com o registro do objeto, e o
// albedo da superfície nele (`closure_albedo`; 1 no céu e sem superfície).
// Determinística: o mesmo raio, o mesmo estado aleatório e a mesma cena dão a mesma amostra. Sai também se o caminho
// a parte da radiância que veio por caminhos que tocaram uma instância que se moveu desde o quadro anterior
// (`moving`: quem acumula o sinal encurta o histórico na proporção dela).
// Os acertos são os de `refraction_scene` (a malha ou a superfície de um volume, a água das partículas: T065e).
// Requer: NONE, refraction, refraction_interface, refraction_media, refraction_scene, ray_scene, ray_hit, camera_space,
// ray_direct, closure_eval, scene_environment, scene_indirect_lighting, scene_ambient_lighting, scene_ambient, ray_media_transmittance,
// ray_media_scatter, refraction_frame.

/** Distância máxima dos raios. */
const REFRACTION_FAR: f32 = 1.0e6;
/**
 * Teto de passos de um caminho: cada passo é um acerto, e todo acerto em interface conta no limite de interfaces (até
 * 32, `REFRACTION_MAX_INTERFACES`), então o caminho acaba antes; o teto só garante que nenhum laço prenda a GPU.
 */
const REFRACTION_STEP_LIMIT: u32 = 34u;

/**
 * Peso mínimo do caminho (por canal, desde a câmera) para olhar o lobo raro antes da roleta (T065i). Abaixo dele — os
 * ramos da reflexão de Fresnel das duas primeiras interfaces, de 4 % no vidro fora do rasante — o lobo raro só faria
 * vagalume (4× a média do pixel) vendo algo 40× mais claro que o pixel, e olhar custa um traçado a mais em toda
 * interface: na lente, a reflexão interna acha o próprio vidro de novo (+10 ms em 33).
 */
const REFRACTION_LOOK_WEIGHT: f32 = 0.1;

/**
 * Origem do raio que sai da interface no ponto `p` (face `nf`) na direção `dir`: andando sobre a própria linha do raio
 * até ficar a 1e-5·(tamanho das coordenadas) da superfície — a precisão do ponto cai com elas (~80 passos do
 * arredondamento de f32). Era 2e-4: a 500 m da origem o raio rasante do reflexo do mar nascia metros adiante, debaixo da
 * onda seguinte, e o reflexo se perdia (os pontos escuros do mar, spec 050). Afastar pela normal
 * desloca a linha de lado, e numa lupa (ampliação forte perto das dobras da cáustica) uma fração de milímetro no ponto
 * de saída cria ou apaga traços inteiros da imagem.
 */
fn refraction_departure(p: vec3f, nf: vec3f, dir: vec3f) -> vec3f {
    let gap = 1e-5 * max(1.0, max(abs(p.x), max(abs(p.y), abs(p.z))));
    return p + dir * (gap / max(abs(dot(dir, nf)), 0.05));
}

/** Estado aleatório da amostra do pixel `pixel` (índice linear) no quadro `frame`. */
fn refraction_seed(pixel: u32, frame: u32) -> u32 {
    return random_seed(RANDOM_STREAM_REFRACTION, pixel, frame);
}

/** Número uniforme em [0, 1) do estado do caminho. */
fn refraction_random(state: ptr<function, u32>) -> f32 {
    return random_unit(random_next(state));
}

/** A pilha de meios da câmera no quadro. */
fn refraction_camera_stack() -> RefractionStack {
    var s = refraction_empty_stack();
    for (var k = 0u; k < REFRACTION_MAX_MEDIA; k++) {
        let a = textureLoad(refraction_frame, vec2u(2u * k, 0u), 0);
        let b = textureLoad(refraction_frame, vec2u(2u * k + 1u, 0u), 0);
        if (a.x == NONE) { continue; }
        s.media[s.count] = RefractionMedium(a.x, a.y, bitcast<f32>(a.z), bitcast<f32>(a.w), bitcast<f32>(b.x), b.y, b.z,
            b.w);
        s.count += 1u;
    }
    return s;
}

/** O fechamento é uma interface dielétrica (com a probabilidade do peso da transmissão)? */
fn refraction_takes_interface(c: Closure, state: ptr<function, u32>) -> bool {
    if (c.transmission_weight <= 0.0) { return false; }
    return c.transmission_weight >= 1.0 || refraction_random(state) < c.transmission_weight;
}

/**
 * Luz que sai de um ponto opaco atingido para quem vê de `v` (rgb); no w, a luminância da luz que instâncias que se
 * moveram tapam nele (a luz do ponto muda sem que o ponto mude: a marca de movimento vale para ele, na medida dessa luz).
 * `share` é a fração do pixel que o caminho carrega até o ponto (o maior canal do peso dele).
 */
fn refraction_shade(c: Closure, hit: RayHit, v: vec3f, seed: u32, share: f32) -> vec4f {
    let n = select(hit.normal, -hit.normal, dot(hit.normal, v) < 0.0);
    let direct = ray_direct_marked(c, hit.position, n, v, refraction.light_count, seed, share, vec2f(0.0));
    // A luz ambiente sem oclusão (`scene_ambient_lighting`: o hemisfério, o céu sem a iluminação global), como no desenho.
    let ambient = scene_ambient_lighting(c, hit.position, n, v);
    return vec4f(closure_emitted(c, n, v) + direct.xyz + ambient + scene_indirect_lighting(c, hit.position, n, v),
        direct.w);
}

/** Microfacetas candidatas por interface áspera (a escolha de cada lobo entre elas, sem traçar nada a mais). */
const REFRACTION_FACETS: u32 = 8u;

/**
 * Pontos do espalhamento simples por trecho do caminho no meio (orçamento fixo por trecho): do perfil do renderizador
 * (`transport.scatterSteps`; spec 042, T068), na preparação do kernel.
 */
override REFRACTION_SCATTER_STEPS: u32 = 4u;

/**
 * A fração da luz da fonte `i` que chega ao ponto `x` dentro do meio `m` (rgb), vinda pela direção `l` — a sombra, para
 * a luz das fontes no meio (`medium_light`, que leva a luz da fonte e o `light_transmission`); quando o meio é o de uma
 * malha, pela superfície dela que o raio da luz cruza — o Fresnel exato na entrada da
 * luz e a extinção do meio até lá. Em linha reta, como a luz das fontes pela água do campo (`field_light_through`): o
 * desvio da luz na superfície (o foco) é o das cáusticas, que o corrigem nas superfícies, não no meio.
 */
fn refraction_light_through(i: u32, x: vec3f, m: RefractionMedium, l: vec3f, dist: f32) -> vec3f {
    var e = vec3f(1.0);
    var start = x;
    var left = min(dist, 1e6);
    // A folha que a luz das fontes atravessa em linha reta (a água ampla) já tem a perda da travessia em
    // `light_transmission` (`ray_light_through`), que quem chama aplica, e não tapa o raio de sombra.
    if (m.instance != NONE && !refraction_is_volume(m.instance) && !ray_scene_light_through(m.instance)) {
        let exit = ray_scene_hit(x, l, left);
        if (exit.instance == m.instance) {
            let cos_i = abs(dot(exit.normal, l));
            e *= (1.0 - refraction_fresnel(cos_i, 1.0, refraction_ior(m, -1)))
                * exp(-(refraction_medium_sigma(m) + refraction_medium_scatter(m)) * exit.t);
            start = exit.position + exit.normal * select(-1e-3, 1e-3, dot(exit.normal, l) > 0.0);
            left = max(left - exit.t, 0.0);
        }
    }
    // A luz declarada sem sombra não a tem aqui também (spec 042, T084).
    if (lights[i].castShadow != 0u && ray_scene_trace(start, l, left, true, NONE).instance != NONE) {
        return vec3f(0.0);
    }
    return e;
}

/**
 * A luz de uma fonte escolhida pela regra comum (`medium_light`) espalhada no ponto `x` do meio `m` para o caminho de
 * direção `d`: a de área por um ponto sorteado dela, a sombra pelo meio do trecho (`refraction_light_through`).
 */
fn refraction_medium_light(m: RefractionMedium, x: vec3f, d: vec3f, phase: MediumPhase,
    state: ptr<function, u32>) -> vec3f {
    let turn = vec2f(refraction_random(state), refraction_random(state));
    let s = medium_light_choose(x, d, phase, refraction.light_count, turn, 1u,
        u32(refraction_random(state) * 16777216.0), NONE);
    if (all(s.radiance <= vec3f(0.0))) { return vec3f(0.0); }
    return s.radiance * refraction_light_through(s.light, x, m, s.l, s.dist);
}

/**
 * A luz das fontes espalhada uma vez para o caminho ao longo do trecho de `o` na direção `d`, de comprimento `t`, no
 * meio `m` (spec 034, T067e): a integral de σs e^(−σt s) · fase · luz no ponto, por `REFRACTION_SCATTER_STEPS` pontos
 * estratificados e sorteados pela extinção do canal que vai mais longe (a densidade e^(−σ s) no trecho; os outros canais
 * pesam pela razão, que só cai), uma fonte por ponto sorteada entre as usadas (o peso, a contagem). Sem espalhamento no
 * meio, nada. A luz do céu espalhada no meio não entra (só a das fontes).
 */
fn refraction_inscatter(m: RefractionMedium, o: vec3f, d: vec3f, t: f32, state: ptr<function, u32>) -> vec3f {
    let scatter = refraction_medium_scatter(m);
    let count = min(min(refraction.light_count, arrayLength(&lights)), LIGHT_LIMIT);
    if (all(scatter <= vec3f(0.0)) || count == 0u || t <= 0.0) { return vec3f(0.0); }
    let ext = refraction_medium_sigma(m) + scatter;
    // A densidade dos pontos: o canal de menor extinção entre os que espalham (o que vai mais longe no trecho).
    let far = vec3f(select(1e30, ext.x, scatter.x > 0.0), select(1e30, ext.y, scatter.y > 0.0),
        select(1e30, ext.z, scatter.z > 0.0));
    let sigma = min(far.x, min(far.y, far.z));
    let span = min(t, REFRACTION_FAR);
    let uniform = sigma * span < 1e-4;
    let mass = select((1.0 - exp(-sigma * span)) / max(sigma, 1e-30), span, uniform);
    let phase = medium_phase_of_hg(refraction_medium_anisotropy(m));
    var sum = vec3f(0.0);
    for (var k = 0u; k < REFRACTION_SCATTER_STEPS; k++) {
        let u = (f32(k) + refraction_random(state)) / f32(REFRACTION_SCATTER_STEPS);
        let s = select(-log(max(1.0 - u * (1.0 - exp(-sigma * span)), 1e-30)) / max(sigma, 1e-30), u * span, uniform);
        // σs e^(−σt s) / pdf(s), pdf = e^(−σ s) / mass.
        let w = scatter * exp(-(ext - vec3f(select(sigma, 0.0, uniform))) * s) * mass;
        let x = o + d * s;
        sum += w * refraction_medium_light(m, x, d, phase, state);
    }
    return sum / f32(REFRACTION_SCATTER_STEPS);
}

/**
 * A névoa no trecho de `o` na direção `d`, de comprimento `t`, de um caminho depois da primeira interface (T075; a do
 * trecho da câmera vem dos froxels na composição): no xyz a luz das fontes que ela espalha para o caminho — um ponto
 * sorteado no trecho (`ray_media_scatter`: σs da névoa nele, × a transmitância dela até ele × o comprimento), uma fonte
 * sorteada, a luz até o ponto pelo meio `m` —; no w, nada. A transmitância do trecho é `ray_media_transmittance`; o
 * espalhamento do meio do trecho (a água, o vidro turvo) é o de `refraction_inscatter`. O trecho que escapa vai até
 * `REFRACTION_FOG_REACH`: a névoa é local (as caixas e esferas dos volumes); o céu visto pela névoa ao longe é o dos
 * froxels no trecho da câmera.
 */
fn refraction_fog_inscatter(m: RefractionMedium, o: vec3f, d: vec3f, t: f32, state: ptr<function, u32>) -> vec3f {
    let count = min(min(refraction.light_count, arrayLength(&lights)), LIGHT_LIMIT);
    if (count == 0u || t <= 0.0) { return vec3f(0.0); }
    let at = t * refraction_random(state);
    let x = o + d * at;
    let s = ray_media_scatter(x);
    if (all(s.scatter <= vec3f(0.0))) { return vec3f(0.0); }
    return s.scatter * ray_media_transmittance(o, d, at) * t * refraction_medium_light(m, x, d, s.phase, state);
}

/** Alcance do trecho que escapa para a névoa dos caminhos depois da primeira interface. */
const REFRACTION_FOG_REACH: f32 = 1.0e3;

/**
 * As fontes com tamanho visíveis que o trecho (o, d) do caminho atinge antes de `tmax` (`light_sources_seen`, spec 042):
 * as luzes não são geometria da cena — sem isto o caminho que sai na direção de um painel só via o que está atrás dele.
 * No escape (`tmax` no alcance do caminho), também o disco das direcionais (o sol; spec 042, T031): a iluminância sobre
 * o ângulo sólido do disco, com o meio até ele (`light_transmission`: a atmosfera, as nuvens, a água). Cada fonte com o
 * peso do ramo pelo lobo `lobe` do nó de onde o trecho saiu; as sem tamanho não têm imagem.
 */
fn refraction_sources_seen(o: vec3f, d: vec3f, tmax: f32, lobe: f32) -> vec3f {
    let count = min(min(refraction.light_count, arrayLength(&lights)), LIGHT_LIMIT);
    var sum = light_sources_seen(o, d, tmax, count, lobe);
    if (tmax < REFRACTION_FAR) { return sum; }
    for (var i = 0u; i < count; i++) {
        let light = lights[i];
        if (light.kind != 0u || !light_source_visible(light) || light.source.x <= 0.0) { continue; }
        if (light_source_hit(light, o, d, tmax) < 0.0) { continue; }
        let omega = light_source_solid_angle(light, o);
        let branch = 1.0 - light_source_weight(omega, lobe);
        sum += light.color.rgb * light.intensity / max(omega, 1e-12) * light_transmission(i, o) * branch;
    }
    return sum;
}

/** O ângulo sólido do lobo do nó de onde saiu o trecho que `refraction_node_at` resolve (o do registro do caminho). */
var<private> refraction_lobe_from: f32 = 0.0;

/**
 * A luz das fontes com tamanho (as de área; a pontual e a de foco com raio; o disco das direcionais, o sol) refletida
 * por uma interface para quem vê de `v` (spec 042, R5: a amostragem da fonte no nó): no ponto `p` de normal de face `nf` e de sombreamento
 * `ns`, com o lobo GGX de α `alpha` e o Fresnel exato entre os índices `n1` e `n2` — o lobo que o ramo refletido
 * sorteia. Cada fonte por pontos dela (`light_source_point`: a grade da de área), com o raio de sombra até o ponto e o
 * peso da amostragem, `light_source_weight`; o resto da luz dela chega pelo ramo refletido que a atinge
 * (`light_sources_seen`, `refraction_sources_seen`). No w, a luminância da luz tapada por instâncias que se moveram.
 * Substitui o brilho próprio da refração (`refraction_glint`, só do sol, com a rugosidade alargada pelo disco): a mesma
 * regra para toda fonte com tamanho.
 */
fn refraction_direct_sources(p: vec3f, nf: vec3f, ns: vec3f, v: vec3f, alpha: f32, n1: f32, n2: f32, lobe: f32,
    seed: u32) -> vec4f {
    let n = select(nf, -nf, dot(nf, v) < 0.0);
    let nb = select(ns, -ns, dot(ns, v) < 0.0);
    let nv = max(dot(nb, v), 1e-4);
    let a2 = max(alpha * alpha, 1e-8);
    let count = min(min(refraction.light_count, arrayLength(&lights)), LIGHT_LIMIT);
    var sum = vec4f(0.0);
    for (var i = 0u; i < count; i++) {
        let light = lights[i];
        if (light_source_shape(light) == LIGHT_SHAPE_NONE || light.source.x <= 0.0) { continue; }
        let weight = light_source_weight(light_source_solid_angle(light, p), lobe);
        if (weight <= 0.0) { continue; }
        let samples = ray_light_samples(light, p, 1.0);
        let h0 = pcg_hash(seed ^ (i * 0x9E3779B9u));
        let turn = vec2f(f32(h0 & 0xFFFFu), f32(h0 >> 16u)) / 65536.0;
        let through = light_transmission(i, p);
        var part = vec4f(0.0);
        for (var k = 0u; k < RAY_SOURCE_SAMPLES; k++) {
            if (k >= samples) { break; }
            let u = select(turn, (vec2f(f32(k & 1u), f32(k >> 1u)) + turn) * 0.5, samples > 1u);
            let inc = light_source_point(light, p, u);
            let nl = dot(nb, inc.l);
            if (nl <= 0.0 || dot(n, inc.l) <= 0.0 || all(inc.radiance <= vec3f(0.0))) { continue; }
            let h = normalize(v + inc.l);
            let f = refraction_fresnel(max(dot(v, h), 0.0), n1, n2);
            let response = f * bsdf_d_ggx(max(dot(nb, h), 0.0), a2) * bsdf_v_smith_correlated(nv, nl, a2) * nl
                * inc.radiance * through;
            var blocker = NONE;
            if (light.castShadow != 0u) {
                blocker = ray_scene_trace(p + n * 1e-3, inc.l, min(inc.dist, 1e6) * 0.999, true, NONE).instance;
            }
            if (blocker != NONE) {
                let moved = ray_instance_moved_at(ray_scene_info.instanceFirst + blocker * RAY_INSTANCE_WORDS);
                part.w += select(0.0, luminance(response), moved);
                continue;
            }
            part += vec4f(response, 0.0);
        }
        sum += part * (weight / f32(samples));
    }
    return sum;
}

/**
 * Refletância da parede fina (`closure_thin_walled`) por canal: a placa de espessura zero no meio `outside`, com as
 * reflexões múltiplas entre as duas faces somadas, R + T²R/(1 − R²) = 2R/(1 + R), R o Fresnel da face (a referência).
 */
fn refraction_thin_reflectance(c: Closure, outside: RefractionMedium, cos_i: f32) -> vec3f {
    let slab = closure_dispersion_iors(c.transmission_ior, c.transmission_abbe);
    var out: vec3f;
    for (var k = 0; k < 3; k++) {
        let r = refraction_fresnel(cos_i, refraction_medium_ior(outside)[k], slab[k]);
        out[k] = 2.0 * r / (1.0 + r);
    }
    return out;
}

/** Direção espelhada de `d` na face `nf`. */
fn refraction_mirror(d: vec3f, nf: vec3f) -> vec3f {
    return d - nf * (2.0 * dot(d, nf));
}

/**
 * Os lobos da parede fina no acerto `hit` (fechamento `c`) para o raio `d` no meio `outside`: o reflexo pela normal de
 * sombreamento (0 se cai atrás da face) e a passagem sem desvio, com a refletância 2R/(1 + R) pelo cosseno nela.
 */
struct RefractionThin {
    nf: vec3f,
    reflect_dir: vec3f,
    reflect_weight: vec3f,
    transmit_weight: vec3f,
}

/**
 * A largura (m) que o pixel do caminho cobre no acerto que se resolve agora (a gota menor que ela entra pela média no
 * pixel, `scene_wetness_slope`): quem segue um caminho de câmera a escreve antes de resolver o acerto; 0 (no ponto) para
 * os outros.
 */
var<private> refraction_wet_footprint: f32 = 0.0;

/**
 * O que se vê pela água da interface resolvida agora muda de um quadro para o outro (`scene_wetness_moving`: a cabeça
 * do filete que desce, `refraction_wet_normal`) — conta como movido (`refraction_node_at`), e a reconstrução da meia
 * resolução não guarda ali o valor exato antigo. A gota parada e a faixa do filete não: guardadas, saem na resolução
 * cheia.
 */
var<private> refraction_wet_moved: bool = false;

/**
 * A curvatura (1/m) da água na interface resolvida agora (`scene_wetness_slope`: a calota da gota, o filete; 0 sem
 * água ou na película plana): a gota é uma lente — quem segue o caminho abre o cone do raio por ela
 * (`refraction_chain_follow_one`), e o que se vê pela gota é filtrado na largura que o cone tem lá.
 */
var<private> refraction_wet_curvature: f32 = 0.0;

/**
 * A direção com que o raio volta ao sólido quando sai dele por uma gota e a calota o reflete inteiro (a reflexão interna
 * total na água, `refraction_wet_normal`); nula sem ela. Com ela, a interface do acerto reflete inteira nessa direção.
 */
var<private> refraction_wet_back: vec3f = vec3f(0.0);

/**
 * A volta da gota ao sólido (`refraction_wet_back`) também reflete inteira na face dele (o índice do sólido menor que o
 * da água; na parede fina, a volta direto ao meio de fora): a lâmina guia o raio para longe da gota (T075).
 */
var<private> refraction_wet_trapped: bool = false;

/**
 * A normal de sombreamento `ns` com a água do sólido (spec 034, T066d; ponto `scene_wetness_slope`) para o raio `d`: a
 * superfície da água (a película ou a calota da gota) tem a normal n − ∇h, e o raio passa por duas interfaces — o ar e a
 * água por ela, a água e o sólido de índice `ior` pela face plana. Devolve a normal da interface única do ar com o sólido
 * que dá a mesma direção (Snell na forma vetorial: η₁ d − η₂ t é paralelo à normal): a gota é uma lente — o fundo
 * refratado dentro dela, a borda escura onde o raio sai rasante ou volta (a reflexão interna total na saída pela água
 * vira a do sólido pela normal da água). Na película plana (∇h = 0), nada muda: a água fina e uniforme sobre o vidro liso
 * é quase invisível também na realidade.
 */
fn refraction_wet_normal(ns: vec3f, hit: RayHit, ior: f32, d: vec3f) -> vec3f {
    // Só nos sólidos: a superfície de um volume (a própria água) não tem película — mas é curva: a lente dela abre o
    // cone de quem segue (`refraction_chain_lens`), como a gota.
    if (refraction_is_volume(hit.instance)) {
        refraction_wet_curvature = max(refraction_wet_curvature, refraction_volume_curvature(hit));
        return ns;
    }
    let wet = scene_wetness_slope(hit.position, hit.normal, refraction_wet_footprint);
    let slope = wet.xyz;
    refraction_wet_curvature = max(refraction_wet_curvature, wet.w);
    if (dot(slope, slope) <= 0.0) { return ns; }
    refraction_wet_moved = refraction_wet_moved || scene_wetness_moving(hit.position, hit.normal,
        refraction_wet_footprint);
    let n = hit.normal;
    let side = select(-1.0, 1.0, dot(ns, n) >= 0.0);
    // A água fica do lado de `n` (a película é a da face).
    let nw = normalize(n - slope);
    let water = 1.333;
    if (dot(d, n) < 0.0) {
        // De fora: ar → água → sólido.
        let t1 = refract(d, nw, 1.0 / water);
        let t2 = refract(t1, n, water / ior);
        if (dot(t2, t2) <= 0.0) { return side * nw; }
        return side * normalize(d - ior * t2);
    }
    // De dentro: sólido → água → ar.
    let t1 = refract(d, -n, ior / water);
    if (dot(t1, t1) <= 0.0) { return ns; }
    let t2 = refract(t1, -nw, water);
    if (dot(t2, t2) > 0.0) { return side * normalize(ior * d - t2); }
    // A reflexão interna total na calota: o raio volta para dentro da gota. As voltas seguintes acertam a calota do
    // outro lado (ela é simétrica: a inclinação oposta); a que sai pela calota é a transmissão (a normal equivalente
    // dela), a que desce para a base volta ao sólido com a direção exata (`refraction_wet_back`: a interface reflete
    // inteira por ela). Preto aqui era a meia gota escura no vidro molhado visto de lado: o reflexo pela normal da água
    // saía pela face plana com a pilha ainda no sólido, e o caminho se perdia até o teto de interfaces.
    var r = reflect(t1, nw);
    for (var k = 0u; k < REFRACTION_WET_BOUNCES; k++) {
        if (dot(r, n) < 0.0) { break; }
        let nk = normalize(n + select(slope, -slope, (k & 1u) != 0u));
        let out = refract(r, -nk, water);
        if (dot(out, out) > 0.0) { return side * normalize(ior * d - out); }
        r = reflect(r, nk);
    }
    // Ainda subindo depois das voltas (rasante na borda): desce pela base (o espelho na face plana).
    if (dot(r, n) >= 0.0) { r = r - 2.0 * dot(r, n) * n; }
    refraction_wet_back = refract(r, n, water / ior);
    refraction_wet_trapped = dot(refraction_wet_back, refraction_wet_back) <= 0.0;
    return ns;
}

/** Teto das voltas do raio dentro da gota na reflexão interna total (`refraction_wet_normal`). */
const REFRACTION_WET_BOUNCES: u32 = 4u;

fn refraction_thin(c: Closure, hit: RayHit, d: vec3f, outside: RefractionMedium) -> RefractionThin {
    let nf = select(hit.normal, -hit.normal, dot(hit.normal, d) > 0.0);
    // A água sobre a parede fina: as faces paralelas não desviam o raio, e ele passa à água (e volta dela) direto do
    // meio de fora — o índice da gota contra o de fora, não o do vidro (T075).
    let ns = refraction_wet_normal(refraction_shading_normal(c.normal, hit.normal, nf, d), hit,
        refraction_medium_ior(outside).y, d);
    let f = refraction_thin_reflectance(c, outside, abs(dot(d, ns)));
    let r = refraction_mirror(d, ns);
    return RefractionThin(nf, r, select(f, vec3f(0.0), dot(r, nf) <= 0.0), vec3f(1.0) - f);
}

/**
 * O que a interface atingida faz com a pilha: os cruzamentos (o da instância atingida e, se houver, o da dielétrica
 * coincidente — `count` 1 ou 2), os meios antes e depois, a face voltada para o raio e a rugosidade. Os cruzamentos, não
 * a pilha de depois: quem segue o caminho os aplica à própria pilha (pilhas inteiras em cada passo esgotam os
 * registradores e derrubam a ocupação do traçado).
 */
struct RefractionCrossing {
    p: vec3f,
    nf: vec3f,
    /** A normal de sombreamento (a do material no sentido de `nf`; sem ela, `nf`). */
    ns: vec3f,
    first: RefractionCross,
    second: RefractionCross,
    count: u32,
    before: RefractionMedium,
    next: RefractionMedium,
    /** A borda é interface (`crosses`: muda o meio corrente)? */
    crosses: bool,
    alpha: f32,
}

/** O cruzamento da borda da instância do acerto `hit` (fechamento `c`). */
fn refraction_cross_of(hit: RayHit, c: Closure) -> RefractionCross {
    return RefractionCross(refraction_medium(c, hit.instance), hit.face < 0.0);
}

/** A pilha `s` depois dos cruzamentos da interface `x`. */
fn refraction_crossed(s: RefractionStack, x: RefractionCrossing) -> RefractionStack {
    let one = refraction_applied(s, x.first);
    if (x.count > 1u) { return refraction_applied(one, x.second); }
    return one;
}

/**
 * A dielétrica coincidente com o acerto `hit` do raio (o, d): outra instância a menos de 1e-5·(1 + t) — só o trecho
 * [t − tol, t + tol] em volta do acerto: a hierarquia desce só pelos nós que contêm o ponto (o custo é a profundidade
 * dela, não outra travessia inteira). A superfície de um volume não tem malha coincidente a procurar.
 */
fn refraction_coincident(o: vec3f, d: vec3f, hit: RayHit) -> RayHit {
    if (refraction_is_volume(hit.instance)) { return ray_miss(); }
    let tol = 1e-5 * (1.0 + hit.t);
    let start = max(hit.t - tol, 0.0);
    return ray_scene_hit_excluding(o + d * start, d, hit.t + tol - start, hit.instance);
}

/**
 * A interface no acerto `hit` (fechamento `c`) do raio de direção `d`, com a dielétrica coincidente `other` (fechamento
 * `c2`; `NONE` sem ela) cruzada junto, como a referência — os fechamentos já avaliados (spec 039: fora do traçado).
 */
fn refraction_crossing_at(d: vec3f, hit: RayHit, c: Closure, other: RayHit, c2: Closure, s: RefractionStack)
    -> RefractionCrossing {
    var out: RefractionCrossing;
    out.p = hit.position;
    out.nf = select(hit.normal, -hit.normal, dot(hit.normal, d) > 0.0);
    out.ns = refraction_wet_normal(refraction_shading_normal(c.normal, hit.normal, out.nf, d), hit, c.dielectric_ior, d);
    out.first = refraction_cross_of(hit, c);
    out.count = 1u;
    var rough = c.transmission_roughness;
    if (other.instance != NONE && c2.transmission_weight > 0.0) {
        out.second = refraction_cross_of(other, c2);
        out.count = 2u;
        rough = max(rough, c2.transmission_roughness);
    }
    out.before = refraction_current(s);
    out.next = refraction_current(refraction_crossed(s, out));
    out.crosses = out.before.instance != out.next.instance;
    out.alpha = rough * rough;
    return out;
}

/**
 * Resultado de um caminho: a radiância, a energia que restava no limite de interfaces (por canal), onde ele termina —
 * o ponto de mundo e, em bits, o registro `Renderable` do objeto (`NONE`: o céu, ou sem registro) — e o albedo da
 * superfície nesse ponto (1 no céu e sem superfície) — e a luz que mudou com instâncias que se moveram (`moving`): a
 * radiância dos caminhos que tocaram uma delas e a luz que a sombra delas tapa.
 */
struct RefractionPath {
    radiance: vec3f,
    truncated: vec3f,
    end: vec4f,
    albedo: vec3f,
    moving: vec3f,
}

/** Fim de um caminho no ponto `p` do registro `record`. */
fn refraction_end(p: vec3f, record: u32) -> vec4f {
    return vec4f(p, bitcast<f32>(record));
}

/**
 * O que um trecho de caminho acha no acerto seguinte: o fim (`done`: a radiância do opaco ou do céu, ou `truncated` 1 no
 * limite de interfaces, com a radiância de `scene_ambient`; sem a absorção), uma borda que não muda o meio (`passes`: o raio segue reto depois dos
 * cruzamentos) ou uma interface — a absorção até ela (`through`, com o canal sorteado na dispersão já separado), a
 * probabilidade da reflexão na roleta e os dois lobos que saem dela, com o peso de cada um (o Fresnel vezes o peso do
 * lobo); a reflexão fica na pilha, a transmissão (e a passagem) aplicam os cruzamentos (`first` e `second`, `count`
 * deles: 0 na parede fina). O nó não leva pilha: quem segue o caminho guarda a sua (pilhas inteiras em cada passo
 * esgotam a memória da invocação). `end` e `albedo`: onde o trecho termina (o fim, ou a interface se o lobo seguido se
 * perde).
 */
struct RefractionNode {
    done: bool,
    /** A instância do acerto se moveu desde o quadro anterior. */
    moved: bool,
    /** A luminância da luz que instâncias que se moveram tapam no ponto opaco (`ray_direct_marked`). */
    blocked: f32,
    passes: bool,
    radiance: vec3f,
    truncated: f32,
    end: vec4f,
    albedo: vec3f,
    through: vec3f,
    p: vec3f,
    nf: vec3f,
    interfaces: u32,
    channel: i32,
    p_reflect: f32,
    reflect_dir: vec3f,
    reflect_weight: vec3f,
    transmit_dir: vec3f,
    transmit_weight: vec3f,
    first: RefractionCross,
    second: RefractionCross,
    count: u32,
    /**
     * A dispersão começa nesta interface e quem segue abre um caminho por canal:
     * a microfaceta `m`, as normais e α dela e os índices dos dois lados, por canal, para `refraction_branches`.
     */
    disperse: bool,
    /** O acerto é a superfície de um volume (a água das partículas): a normal dele para fora, para o lado seguinte. */
    vol: bool,
    vol_n: vec3f,
    m: vec3f,
    ns: vec3f,
    alpha: f32,
    ior_before: vec3f,
    ior_next: vec3f,
}

/** Teto de ramos de uma interface: a reflexão e a transmissão, ou a reflexão e um caminho por canal. */
const REFRACTION_BRANCHES: u32 = 4u;

/**
 * Os ramos de uma interface: direção, peso por canal, canal seguido (−1 = os três) e se leva a pilha de depois dos
 * cruzamentos.
 */
struct RefractionBranches {
    dirs: array<vec3f, REFRACTION_BRANCHES>,
    weights: array<vec3f, REFRACTION_BRANCHES>,
    channels: array<i32, REFRACTION_BRANCHES>,
    crossed: array<bool, REFRACTION_BRANCHES>,
    count: u32,
}

/**
 * Os ramos de uma interface dielétrica com a microfaceta `m` (em volta de `ns`, face geométrica `nf`, α) entre os
 * índices por canal `before` e `next`: a reflexão com o Fresnel de cada canal e, com `dispersive`, um caminho por canal
 * (o índice do canal em toda interface seguinte), senão um só pelo verde.
 */
fn refraction_branches(d: vec3f, m: vec3f, ns: vec3f, nf: vec3f, alpha: f32, before: vec3f, next: vec3f,
    dispersive: bool) -> RefractionBranches {
    var b: RefractionBranches;
    b.count = 0u;
    let cos_m = dot(-d, m);
    let f = vec3f(
        refraction_fresnel(cos_m, before.x, next.x),
        refraction_fresnel(cos_m, before.y, next.y),
        refraction_fresnel(cos_m, before.z, next.z),
    );
    let r = refraction_reflect(d, m, ns, nf, alpha);
    if (r.weight > 0.0) {
        b.dirs[b.count] = r.dir;
        b.weights[b.count] = f * r.weight;
        b.channels[b.count] = -1;
        b.crossed[b.count] = false;
        b.count += 1u;
    }
    if (dispersive) {
        for (var k = 0; k < 3; k++) {
            let t = refraction_transmit(d, m, ns, nf, before[k], next[k], alpha);
            if (t.weight <= 0.0) { continue; }
            var only = vec3f(0.0);
            only[k] = (1.0 - f[k]) * t.weight;
            b.dirs[b.count] = t.dir;
            b.weights[b.count] = only;
            b.channels[b.count] = k;
            b.crossed[b.count] = true;
            b.count += 1u;
        }
    } else {
        let t = refraction_transmit(d, m, ns, nf, before.y, next.y, alpha);
        if (t.weight > 0.0) {
            b.dirs[b.count] = t.dir;
            b.weights[b.count] = vec3f((1.0 - f.y) * t.weight);
            b.channels[b.count] = -1;
            b.crossed[b.count] = true;
            b.count += 1u;
        }
    }
    return b;
}

/** A pilha `s` depois dos cruzamentos do nó `n`. */
fn refraction_after_node(s: RefractionStack, n: RefractionNode) -> RefractionStack {
    var out = s;
    if (n.count > 0u) { out = refraction_applied(out, n.first); }
    if (n.count > 1u) { out = refraction_applied(out, n.second); }
    return out;
}

/**
 * O lado, quanto aos volumes, do raio que parte do nó `n` na direção `dir`: depois da superfície de um volume, fora (0)
 * quando a direção aponta para fora dele, dentro (1) quando para dentro — a refração, a reflexão, a parede fina e a
 * passagem —; depois de uma malha, desconhecido (−1). O acerto seguinte não reacerta a superfície de partida.
 */
fn refraction_side_after(n: RefractionNode, dir: vec3f) -> i32 {
    if (!n.vol) { return -1; }
    return select(1, 0, dot(dir, n.vol_n) > 0.0);
}

/**
 * O nó do acerto `hit` do raio (o, d) com o fechamento `c` dele e o da dielétrica coincidente `c2` (`other`; `NONE` sem
 * ela) já avaliados — o que `refraction_advance` faz depois do traçado (spec 039: os fechamentos vêm da onda).
 */
fn refraction_node_at(o: vec3f, d: vec3f, hit: RayHit, c: Closure, other: RayHit, c2: Closure, stack: RefractionStack,
    channel: i32, interfaces: u32, state: ptr<function, u32>, shade: vec4f) -> RefractionNode {
    var n: RefractionNode;
    n.done = true;
    n.disperse = false;
    n.vol = false;
    n.moved = false;
    n.blocked = 0.0;
    n.passes = false;
    n.radiance = vec3f(0.0);
    n.truncated = 0.0;
    n.albedo = vec3f(1.0);
    n.channel = channel;
    n.interfaces = interfaces;
    n.count = 0u;
    n.vol = refraction_is_volume(hit.instance);
    n.vol_n = hit.normal;
    refraction_wet_moved = false;
    refraction_wet_curvature = 0.0;
    refraction_wet_back = vec3f(0.0);
    refraction_wet_trapped = false;
    n.through = refraction_absorb(vec3f(1.0), refraction_current(stack), min(hit.t, REFRACTION_FAR));
    if (hit.instance == NONE) {
        n.radiance = scene_environment(d) + refraction_sources_seen(o, d, REFRACTION_FAR, refraction_lobe_from);
        n.end = refraction_end(o + d * REFRACTION_FAR, NONE);
        return n;
    }
    n.end = refraction_end(hit.position, hit.renderable);
    n.moved = refraction_hit_moved(hit);
    if (!refraction_takes_interface(c, state)) {
        // A luz do ponto opaco, da passada da onda (`refraction_chain_light_main`, spec 034 T078: o mesmo sorteio).
        n.radiance = shade.xyz;
        n.moved = n.moved || shade.w > 0.0;
        n.blocked = shade.w;
        n.albedo = closure_albedo(c);
        return n;
    }
    n.interfaces += 1u;
    if (n.interfaces > refraction.max_interfaces || stack.overflow != 0u) {
        n.truncated = 1.0;
        n.radiance = scene_ambient(hit.position);
        return n;
    }
    n.done = false;
    if (c.transmission_thin > 0.0) {
        // Parede fina: a pilha não muda; reflete pela refletância (a roleta pela do canal seguido, ou pela do verde) ou
        // atravessa sem desviar.
        let thin = refraction_thin(c, hit, d, refraction_current(stack));
        n.moved = n.moved || refraction_wet_moved;
        n.p = hit.position;
        n.nf = thin.nf;
        if (refraction_wet_trapped) {
            // A gota refletiu o raio inteiro de volta e a face o reflete também: a lâmina o guia para longe da gota, e
            // o caminho termina na luz de todas as direções, como no teto de interfaces (T075).
            n.done = true;
            n.truncated = 1.0;
            n.radiance = scene_ambient(hit.position);
            return n;
        }
        if (dot(refraction_wet_back, refraction_wet_back) > 0.0) {
            // A gota refletiu o raio inteiro de volta (a reflexão interna total na calota, como no sólido, T075): na
            // parede fina ele sai do lado de onde veio, na direção da refração da água para o meio de fora (`wetBackExit`).
            n.p_reflect = 1.0;
            n.reflect_dir = refraction_wet_back;
            n.reflect_weight = vec3f(1.0);
            n.transmit_dir = refraction_wet_back;
            n.transmit_weight = vec3f(0.0);
            return n;
        }
        let f = thin.reflect_weight;
        n.p_reflect = clamp(select(f.y, f[max(n.channel, 0)], n.channel >= 0), 1e-4, 1.0 - 1e-4);
        n.reflect_dir = thin.reflect_dir;
        n.reflect_weight = f;
        n.transmit_dir = d;
        n.transmit_weight = thin.transmit_weight;
        return n;
    }
    let x = refraction_crossing_at(d, hit, c, other, c2, stack);
    n.moved = n.moved || refraction_wet_moved;
    n.p = x.p;
    n.nf = x.nf;
    n.first = x.first;
    n.second = x.second;
    n.count = x.count;
    if (!x.crosses) {
        n.passes = true;
        return n;
    }
    if (refraction_wet_trapped) {
        // A volta da gota reflete inteira também na face do sólido: a lâmina guia o raio para longe (T075).
        n.done = true;
        n.truncated = 1.0;
        n.radiance = scene_ambient(hit.position);
        return n;
    }
    if (dot(refraction_wet_back, refraction_wet_back) > 0.0) {
        // A gota refletiu o raio inteiro de volta ao sólido: um lobo só, sem roleta nem dispersão.
        n.p_reflect = 1.0;
        n.reflect_dir = refraction_wet_back;
        n.reflect_weight = vec3f(1.0);
        n.transmit_dir = refraction_wet_back;
        n.transmit_weight = vec3f(0.0);
        return n;
    }
    if (n.channel < 0 && (refraction_dispersive(x.before) || refraction_dispersive(x.next))) {
        // A dispersão começa aqui: quem segue abre um caminho por canal.
        n.disperse = true;
        n.alpha = x.alpha;
        n.ns = x.ns;
        n.ior_before = refraction_medium_ior(x.before);
        n.ior_next = refraction_medium_ior(x.next);
        n.m = refraction_microfacet(d, x.ns, x.alpha, vec2f(refraction_random(state), refraction_random(state)));
        return n;
    }
    let n1 = refraction_ior(x.before, n.channel);
    let n2 = refraction_ior(x.next, n.channel);
    let alpha = x.alpha;
    // A rugosidade no nó: quem segue o caminho decide por ela se a interface é lisa (os dois lobos sem sorteio) ou
    // áspera (a microfaceta sorteada: a roleta e a marca de sorteio). Sem isto ela ficava em zero fora da dispersão, e
    // a interface áspera era tratada como lisa.
    n.alpha = alpha;
    // A normal de sombreamento e os índices, para a luz das fontes amostrada no nó (`refraction_direct_sources`).
    n.ns = x.ns;
    n.ior_before = vec3f(n1);
    n.ior_next = vec3f(n2);
    let u = vec2f(refraction_random(state), refraction_random(state));
    if (alpha <= 1e-4) {
        let f = refraction_fresnel(dot(-d, x.ns), n1, n2);
        let r = refraction_reflect(d, x.ns, x.ns, x.nf, alpha);
        let t = refraction_transmit(d, x.ns, x.ns, x.nf, n1, n2, alpha);
        n.p_reflect = f;
        n.reflect_dir = r.dir;
        n.reflect_weight = vec3f(f * r.weight);
        n.transmit_dir = t.dir;
        n.transmit_weight = vec3f((1.0 - f) * t.weight);
        return n;
    }
    // A interface áspera: `REFRACTION_FACETS` microfacetas da distribuição visível (estratificadas em volta de `u`), e
    // de cada lobo uma delas, escolhida na proporção do que ela contribui para ele (o Fresnel dela × o peso da saída);
    // o peso do lobo é a média das contribuições. A mesma esperança de uma microfaceta só, sem o grão dela: de raspão o
    // Fresnel vai de 0,1 a 1 de uma microfaceta para a outra, e com uma só por pixel a água ao longe saía em grão.
    var reflect_sum = 0.0;
    var transmit_sum = 0.0;
    var fresnel_sum = 0.0;
    var reflect_dir = d;
    var transmit_dir = d;
    let pick = vec2f(refraction_random(state), refraction_random(state));
    for (var k = 0u; k < REFRACTION_FACETS; k++) {
        // Os pontos de uma rede de posto 1 (o passo de Fibonacci), deslocados de `u`.
        let v = fract(u + vec2f((f32(k) + 0.5) / f32(REFRACTION_FACETS), f32(k) * 0.6180339887498949));
        let m = refraction_microfacet(d, x.ns, alpha, v);
        let f = refraction_fresnel(dot(-d, m), n1, n2);
        let r = refraction_reflect(d, m, x.ns, x.nf, alpha);
        let t = refraction_transmit(d, m, x.ns, x.nf, n1, n2, alpha);
        fresnel_sum += f;
        // A escolha com reservatório: a candidata k fica com probabilidade (a contribuição dela) / (a soma até ela).
        let a = f * r.weight;
        reflect_sum += a;
        if (a > 0.0 && fract(pick.x + f32(k) * 0.7548776662466927) * reflect_sum < a) { reflect_dir = r.dir; }
        let b = (1.0 - f) * t.weight;
        transmit_sum += b;
        if (b > 0.0 && fract(pick.y + f32(k) * 0.5698402909980532) * transmit_sum < b) { transmit_dir = t.dir; }
    }
    n.p_reflect = fresnel_sum / f32(REFRACTION_FACETS);
    n.reflect_dir = reflect_dir;
    n.reflect_weight = vec3f(reflect_sum / f32(REFRACTION_FACETS));
    n.transmit_dir = transmit_dir;
    n.transmit_weight = vec3f(transmit_sum / f32(REFRACTION_FACETS));
    return n;
}
