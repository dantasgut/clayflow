// A óptica da água ampla com orçamento fixo (spec 050, fase E): o pixel cuja primeira interface é a face de cima de uma
// folha que a luz das fontes atravessa em linha reta (`REFRACTION_REQUEST_SHEET`: o mar, o rio, o lago — a função
// `material` com `straightLight`), com a câmera fora de todo meio, não entra na fila de caminhos. Por bloco 2 × 2 (o
// representante do quadro, `refraction_block.wgsl`), uma interface só: o acerto do raio da câmera na folha com o
// material avaliado na onda; os dois lobos pela mesma conta da cadeia (`refraction_node_at`: o Fresnel exato, as
// microfacetas da rugosidade das ondas não resolvidas); um raio refletido contra a cena e um raio refratado até o
// fundo, com alcance limitado pela extinção do meio; a luz nos pontos atingidos pela mesma passada da cadeia
// (`refraction_shade`: as fontes com a perda da travessia, as cáusticas, a luz ambiente e a rebatida); Beer–Lambert pelo
// comprimento do raio refratado; e a luz das fontes espalhada pelo meio em forma fechada (o espalhamento simples num
// meio homogêneo sob uma interface plana, com a luz em linha reta como em `ray_light_through`):
//   L = σs · fase · E · (1 − F(μl)) · (1 − e^(−k·s)) / k,  k = σt · (1 + μv/μl),
// com μv e μl os cossenos do raio refratado e da luz com a normal da folha e s o comprimento do raio (sem fundo, o
// limite 1/k). A sombra da luz no meio é a do ponto de entrada (um raio por fonte). O brilho das fontes sem tamanho
// (o sol sem disco) na interface áspera sai do lobo GGX avaliado na direção delas; o das fontes com tamanho, de
// `refraction_direct_sources`, como na cadeia. O raio refratado só acha malhas: a água de partículas debaixo da folha
// é a mesma água (a região de partículas, a faixa de mistura), atravessada sem interface. O raio refletido ou
// refratado que acha outra superfície transmissiva termina nela: a luz do ponto (os lobos de reflexo) e, pela parte que atravessa, a água de outra onda da mesma folha
// vale a deste pixel (1 − F), outra superfície vale a luz de todas as direções (`scene_ambient`), como no teto de
// interfaces da cadeia. Nenhuma pilha de meios, nenhuma vaga, nenhuma lista: o estado é um registro por bloco
// (`RefractionSheet`), em blocos de `arrayLength(&refraction_sheets)` blocos da tela (o cabeçalho leva o primeiro do
// bloco corrente), e a onda leva uma entrada por bloco na primeira passada e duas na segunda. O resultado vai ao
// registro do bloco (`refraction_block_set`), como o da cadeia: a reconstrução e o filtro temporal não mudam.
// Requer: WORKGROUP_SIZE, NONE, REFRACTION_FRAME_COUNT, REFRACTION_REQUEST_SHEET, refraction, refraction_path,
// refraction_block, refraction_block_records, refraction_request, refraction_frame, ray_wave, ray_volume_begin,
// cameras, time, RefractionSheet, refraction_sheets, refraction_sheet_header.

/** Marcas do registro: o pixel terminou no acerto da câmera; algo no caminho se moveu; a interface é áspera. */
const REFRACTION_SHEET_DONE: u32 = 1u;
const REFRACTION_SHEET_MOVED: u32 = 2u;
const REFRACTION_SHEET_SAMPLED: u32 = 4u;
/** O raio refletido e o refratado foram lançados; cada um achou superfície; o refletido achou outra folha de água. */
const REFRACTION_SHEET_ABOVE: u32 = 8u;
const REFRACTION_SHEET_BELOW: u32 = 16u;
const REFRACTION_SHEET_ABOVE_HIT: u32 = 32u;
const REFRACTION_SHEET_BELOW_HIT: u32 = 64u;
const REFRACTION_SHEET_ABOVE_SHEET: u32 = 128u;
const REFRACTION_SHEET_ABOVE_MOVED: u32 = 256u;
const REFRACTION_SHEET_BELOW_MOVED: u32 = 512u;
/** A névoa do trecho refletido deu luz: um ponto sorteado no trecho — a luz do lobo refletido tem ruído a filtrar. */
const REFRACTION_SHEET_ABOVE_SAMPLED: u32 = 1024u;

/** Fontes do pool consideradas no brilho e no espalhamento do meio (as primeiras; um raio de sombra por fonte). */
const REFRACTION_SHEET_LIGHTS: u32 = 4u;
/** O peso (o maior canal) abaixo do qual um lobo não é lançado. */
const REFRACTION_SHEET_CUT: f32 = 1.0e-3;
/** α da microfaceta até o qual a interface é lisa (como `REFRACTION_SMOOTH_ALPHA` da cadeia): sem sorteio. */
const REFRACTION_SHEET_SMOOTH: f32 = 0.01;
/** O raio refratado vai até onde a extinção do canal que vai mais longe deixa e^(−7) da luz (0,1 %). */
const REFRACTION_SHEET_DEPTHS: f32 = 7.0;

/** O primeiro bloco da tela no bloco corrente do traçado. */
fn refraction_sheet_base() -> u32 {
    return atomicLoad(&refraction_sheet_header[0]);
}

/**
 * Há folha a traçar no quadro: a fila deixou os pixels de folha de fora (a câmera fora de todo meio) e contou algum
 * representante (`refraction_queue.wgsl`, no estado do quadro).
 */
fn refraction_sheet_live() -> bool {
    let count = textureLoad(refraction_frame, vec2u(REFRACTION_FRAME_COUNT, 0u), 0);
    return count.z != 0u && count.w != 0u;
}

/** O registro (o índice no bloco corrente) da invocação, ou `NONE` fora do bloco, fora da tela ou sem folha. */
fn refraction_sheet_slot(gid: vec3u, nwg: vec3u) -> u32 {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (i >= arrayLength(&refraction_sheets) || !refraction_sheet_live()) { return NONE; }
    let blocks = (textureDimensions(refraction_request) + vec2u(1u)) / 2u;
    if (refraction_sheet_base() + i >= blocks.x * blocks.y) { return NONE; }
    return i;
}

@compute @workgroup_size(1)
fn refraction_sheet_reset_main() {
    // O complemento de dois (−N em u32), como na cadeia: o primeiro `next` leva ao bloco 0.
    atomicStore(&refraction_sheet_header[0], ~arrayLength(&refraction_sheets) + 1u);
}

@compute @workgroup_size(1)
fn refraction_sheet_next_main() {
    atomicAdd(&refraction_sheet_header[0], arrayLength(&refraction_sheets));
}

/**
 * O acerto do raio da câmera do representante de cada bloco cujo pedido é uma folha, na onda (a entrada do registro), e
 * o registro com o acerto. Os outros blocos ficam vazios.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_sheet_roots_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = refraction_sheet_slot(gid, nwg);
    if (i == NONE) { return; }
    refraction_sheets[i].pixel = NONE;
    let size = textureDimensions(refraction_request);
    let blocks = (size + vec2u(1u)) / 2u;
    let b = refraction_sheet_base() + i;
    let corner = 2u * vec2u(b % blocks.x, b / blocks.x);
    let rep = refraction_block_rep(corner, size);
    var request = vec4u(0u);
    if (rep.z != 0u && refraction_block_turn(corner)) { request = textureLoad(refraction_request, rep.xy, 0); }
    if ((request.y & REFRACTION_REQUEST_SHEET) == 0u) {
        ray_wave_put_empty(i, vec4f(0.0));
        return;
    }
    let pixel = rep.x + rep.y * size.x;
    let ray = camera_ray(active_camera.slot, vec2f(rep.xy) + 0.5, vec2f(size));
    // O raio começa pouco antes da folha pedida no pixel, como na cadeia (`refraction_chain_roots_main`).
    let d = bitcast<f32>(request.x);
    let start = max(ray.near, d - max(0.01, 0.02 * d));
    let hit = ray_scene_hit(ray.origin + ray.dir * start, ray.dir, REFRACTION_FAR);
    let beside = camera_ray(active_camera.slot, vec2f(rep.xy) + vec2f(1.5, 0.5), vec2f(size));
    var s: RefractionSheet;
    s.pixel = pixel;
    s.flags = 0u;
    s.state = refraction_seed(pixel, time.frame);
    s.spread = length(beside.dir - ray.dir);
    s.hit_instance = hit.instance;
    s.hit_t = start + hit.t;
    s.hit_face = hit.face;
    s.hit_renderable = hit.renderable;
    s.hit_position = hit.position;
    s.hit_normal = hit.normal;
    s.radiance = vec3f(0.0);
    refraction_sheets[i] = s;
    if (hit.instance == NONE) {
        ray_wave_put_empty(i, vec4f(0.0));
        return;
    }
    // A largura do cone no acerto (a amostra cobre o bloco 2 × 2): o material se filtra nela.
    refraction_wave_put(i, hit, time.simulated, 2.0 * s.spread * max(s.hit_t, 0.0), vec4f(ray.dir, 1.0));
    ray_wave_tag(i, s.state);
}

/**
 * A luz do ponto de cada registro da onda (`refraction_shade`, como `refraction_chain_light_main`), na carga dele:
 * com `every`, de todo acerto; senão só do que não é todo transmissivo (a espuma sobre a água, o opaco).
 */
fn refraction_sheet_light_one(j: u32, every: bool) {
    let h = ray_wave_entries[j].hit;
    if (h.cls == NONE) { return; }
    let c = ray_wave_entries[j].closure;
    var lit = vec4f(0.0);
    if (every || c.transmission_weight < 1.0) {
        var hit = ray_miss();
        hit.position = h.position;
        hit.normal = h.normal;
        lit = refraction_shade(c, hit, -h.payload.xyz, h.ray, h.payload.w);
    }
    ray_wave_entries[j].hit.payload = lit;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_sheet_light_first_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (j >= atomicLoad(&ray_wave_counts[0])) { return; }
    refraction_sheet_light_one(j, false);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_sheet_light_ends_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (j >= atomicLoad(&ray_wave_counts[0])) { return; }
    refraction_sheet_light_one(j, true);
}

/**
 * A luz das fontes na interface: o brilho das fontes sem tamanho no lobo refletido (`glint`) e a luz delas espalhada
 * pelo meio para o raio refratado sem fundo (`deep`), com a taxa `rate` com que ela se junta ao longo do raio (a luz
 * espalhada até o comprimento s é `deep · (1 − e^(−rate · s))`).
 */
struct RefractionSheetLit {
    glint: vec3f,
    deep: vec3f,
    rate: vec3f,
}

/**
 * A luz das fontes no ponto `p` da folha (normal de face `nf`, de sombreamento `ns`, α `alpha`, índice `n2` do meio
 * `m`) para quem vê de `v`, com o raio refratado `inward`. Por fonte (as `REFRACTION_SHEET_LIGHTS` primeiras): um raio
 * de sombra do ponto, a luz que chega (`light_transmission`: a atmosfera, as nuvens), o lobo GGX com o Fresnel exato na
 * direção da fonte sem tamanho, e o espalhamento simples em forma fechada.
 */
fn refraction_sheet_lit(p: vec3f, nf: vec3f, ns: vec3f, v: vec3f, alpha: f32, n2: f32, m: RefractionMedium,
    inward: vec3f) -> RefractionSheetLit {
    var out = RefractionSheetLit(vec3f(0.0), vec3f(0.0), vec3f(0.0));
    let scatter = refraction_medium_scatter(m);
    let ext = refraction_medium_sigma(m) + scatter;
    let scatters = any(scatter > vec3f(0.0));
    let glints = alpha > 1e-4;
    out.rate = ext;
    if (!scatters && !glints) { return out; }
    let phase = medium_phase_of_hg(refraction_medium_anisotropy(m));
    let count = min(min(refraction.light_count, arrayLength(&lights)), REFRACTION_SHEET_LIGHTS);
    let nv = max(dot(ns, v), 1e-4);
    let a2 = max(alpha * alpha, 1e-8);
    let mu_v = max(-dot(inward, nf), 1e-3);
    var gathered = vec3f(0.0);
    for (var i = 0u; i < count; i++) {
        let light = lights[i];
        let inc = light_incoming(light, p);
        let mu_l = dot(nf, inc.l);
        if (mu_l <= 1e-4 || all(inc.radiance <= vec3f(0.0))) { continue; }
        let sized = light_source_shape(light) != LIGHT_SHAPE_NONE && light.source.x > 0.0;
        if (!scatters && (sized || !glints)) { continue; }
        if (light.castShadow != 0u
            && ray_scene_trace(p + nf * 1e-3, inc.l, min(inc.dist, 1e6) * 0.999, true, NONE).instance != NONE) {
            continue;
        }
        let arriving = inc.radiance * light_transmission(i, p);
        let nl = dot(ns, inc.l);
        if (glints && !sized && nl > 0.0) {
            let h = normalize(v + inc.l);
            let f = refraction_fresnel(max(dot(v, h), 0.0), 1.0, n2);
            out.glint += f * bsdf_d_ggx(max(dot(ns, h), 0.0), a2) * bsdf_v_smith_correlated(nv, nl, a2) * nl * arriving;
        }
        if (scatters) {
            let enters = 1.0 - refraction_fresnel(mu_l, 1.0, n2);
            let k = max(ext * (1.0 + mu_v / mu_l), vec3f(1e-12));
            let a = scatter * medium_phase(phase, dot(inc.l, inward)) * arriving * enters;
            out.deep += a / k;
            gathered += a;
        }
    }
    out.rate = select(ext, gathered / max(out.deep, vec3f(1e-30)), out.deep > vec3f(0.0));
    return out;
}

/**
 * A interface de cada registro, pelo fechamento avaliado na onda: a parte que não atravessa (a espuma) com a luz do
 * ponto; os dois lobos (`refraction_node_at`, sem dispersão: uma interface só), a luz das fontes nela e o
 * espalhamento do meio; os raios a lançar ficam no registro. O acerto que não é a folha termina aqui, com a luz dele.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_sheet_branch_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = refraction_sheet_slot(gid, nwg);
    if (i == NONE) { return; }
    if (refraction_sheets[i].pixel == NONE) { return; }
    ray_volume_begin();
    var s = refraction_sheets[i];
    let size = textureDimensions(refraction_request);
    let px = vec2u(s.pixel % size.x, s.pixel / size.x);
    let ray = camera_ray(active_camera.slot, vec2f(px) + 0.5, vec2f(size));
    let dir = ray.dir;
    s.flags = REFRACTION_SHEET_DONE;
    s.albedo = vec3f(1.0);
    if (s.hit_instance == NONE) {
        s.radiance = scene_environment(dir);
        s.end = refraction_end(ray.origin + dir * REFRACTION_FAR, NONE);
        refraction_sheets[i] = s;
        return;
    }
    var c = ray_wave_entries[i].closure;
    let shade = ray_wave_entries[i].hit.payload;
    let hit = RayHit(s.hit_t, s.hit_instance, 0u, s.hit_renderable, vec2f(0.0), s.hit_face, s.hit_position,
        s.hit_normal, vec2f(0.0));
    if (refraction_hit_moved(hit) || shade.w > 0.0) { s.flags |= REFRACTION_SHEET_MOVED; }
    s.end = refraction_end(hit.position, hit.renderable);
    s.albedo = closure_albedo(c);
    let through = clamp(c.transmission_weight, 0.0, 1.0);
    s.radiance = (1.0 - through) * shade.xyz;
    if (through <= 0.0) {
        refraction_sheets[i] = s;
        return;
    }
    var n: RefractionNode;
    n.done = true;
    var state = s.state;
    if (c.transmission_thin <= 0.0 && s.hit_face > 0.0 && ray_scene_light_through(s.hit_instance)) {
        c.transmission_weight = 1.0;
        c.transmission_abbe = 0.0;
        refraction_wet_footprint = 4.0 * s.spread * s.hit_t;
        refraction_lobe_from = 0.0;
        n = refraction_node_at(ray.origin, dir, hit, c, ray_miss(), closure_zero(), refraction_empty_stack(), -1, 0u,
            &state, vec4f(0.0));
    }
    if (n.done || n.passes) {
        // Não é a folha vista de cima (a borda em que o raio acha outra superfície): a luz de todas as direções pela
        // parte que atravessa, como no teto de interfaces da cadeia.
        s.radiance += through * scene_ambient(hit.position);
        refraction_sheets[i] = s;
        return;
    }
    let medium = refraction_medium(c, s.hit_instance);
    let n2 = n.ior_next.y;
    var lobe = 0.0;
    if (n.alpha > 0.0) {
        lobe = light_lobe_solid_angle(vec2f(n.alpha), abs(dot(n.ns, dir)));
        let direct = refraction_direct_sources(n.p, n.nf, n.ns, -dir, n.alpha, n.ior_before.y, n2, lobe,
            pcg_hash(state ^ 0x51ed270bu));
        s.radiance += through * direct.xyz;
        if (direct.w > 0.0) { s.flags |= REFRACTION_SHEET_MOVED; }
    }
    let lit = refraction_sheet_lit(n.p, n.nf, n.ns, -dir, n.alpha, n2, medium, n.transmit_dir);
    s.radiance += through * lit.glint;
    s.scatter = lit.deep;
    s.rate = lit.rate;
    s.extinction = refraction_medium_sigma(medium) + refraction_medium_scatter(medium);
    s.lobe = lobe;
    s.state = state;
    s.reflect_weight = through * n.reflect_weight;
    s.reflect_dir = n.reflect_dir;
    s.reflect_origin = refraction_departure(n.p, n.nf, n.reflect_dir);
    s.transmit_weight = through * n.transmit_weight;
    s.transmit_dir = n.transmit_dir;
    s.transmit_origin = refraction_departure(n.p, n.nf, n.transmit_dir);
    s.flags &= ~REFRACTION_SHEET_DONE;
    if (n.alpha > REFRACTION_SHEET_SMOOTH) { s.flags |= REFRACTION_SHEET_SAMPLED; }
    if (max(s.reflect_weight.x, max(s.reflect_weight.y, s.reflect_weight.z)) > REFRACTION_SHEET_CUT) {
        s.flags |= REFRACTION_SHEET_ABOVE;
    }
    if (max(s.transmit_weight.x, max(s.transmit_weight.y, s.transmit_weight.z)) > REFRACTION_SHEET_CUT) {
        s.flags |= REFRACTION_SHEET_BELOW;
    }
    refraction_sheets[i] = s;
}

/**
 * Os dois raios de cada registro: o refletido contra a cena e o refratado até o fundo (até onde a extinção deixa luz),
 * com os acertos na onda (as entradas 2i e 2i + 1) e a névoa do trecho refletido.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_sheet_trace_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = refraction_sheet_slot(gid, nwg);
    if (i == NONE) { return; }
    if (refraction_sheets[i].pixel == NONE || (refraction_sheets[i].flags & REFRACTION_SHEET_DONE) != 0u) {
        ray_wave_put_empty(2u * i, vec4f(0.0));
        ray_wave_put_empty(2u * i + 1u, vec4f(0.0));
        return;
    }
    ray_volume_begin();
    var s = refraction_sheets[i];
    var state = s.state;
    var above = ray_miss();
    if ((s.flags & REFRACTION_SHEET_ABOVE) != 0u) {
        above = refraction_scene_hit(s.reflect_origin, s.reflect_dir, REFRACTION_FAR, -1);
        // A névoa no trecho refletido (a do trecho da câmera vem dos froxels na composição), como na cadeia.
        let reach = select(above.t, REFRACTION_FOG_REACH, above.instance == NONE);
        let fog = refraction_fog_inscatter(refraction_air(), s.reflect_origin, s.reflect_dir, reach, &state);
        s.fog = s.reflect_weight * fog;
        if (any(fog > vec3f(0.0))) { s.flags |= REFRACTION_SHEET_ABOVE_SAMPLED; }
        s.reflect_weight *= ray_media_transmittance(s.reflect_origin, s.reflect_dir, reach);
    }
    s.reflect_t = above.t;
    s.reflect_record = above.renderable;
    if (above.instance == NONE) {
        ray_wave_put_empty(2u * i, vec4f(0.0));
    } else {
        s.flags |= REFRACTION_SHEET_ABOVE_HIT;
        if (refraction_hit_moved(above)) { s.flags |= REFRACTION_SHEET_ABOVE_MOVED; }
        if (!refraction_is_volume(above.instance) && ray_scene_light_through(above.instance)) {
            s.flags |= REFRACTION_SHEET_ABOVE_SHEET;
        }
        let w = s.reflect_weight;
        refraction_wave_put(2u * i, above, time.simulated, 2.0 * s.spread * max(s.hit_t + above.t, 0.0),
            vec4f(s.reflect_dir, max(w.x, max(w.y, w.z))));
        ray_wave_tag(2u * i, pcg_hash(state ^ 0x68bc21ebu));
    }
    var below = ray_miss();
    if ((s.flags & REFRACTION_SHEET_BELOW) != 0u) {
        let far = min(s.extinction.x, min(s.extinction.y, s.extinction.z));
        let reach = select(REFRACTION_FAR, min(REFRACTION_FAR, REFRACTION_SHEET_DEPTHS / max(far, 1e-12)), far > 0.0);
        // Só contra as malhas: a água de partículas debaixo da folha é a mesma água (a região de partículas da água
        // ampla, a faixa de mistura no campo) — o raio a atravessa sem interface, com a extinção do meio da folha.
        below = ray_scene_hit(s.transmit_origin, s.transmit_dir, reach);
    }
    s.transmit_t = below.t;
    s.transmit_record = below.renderable;
    if (below.instance == NONE) {
        ray_wave_put_empty(2u * i + 1u, vec4f(0.0));
    } else {
        s.flags |= REFRACTION_SHEET_BELOW_HIT;
        if (refraction_hit_moved(below)) { s.flags |= REFRACTION_SHEET_BELOW_MOVED; }
        let w = s.transmit_weight;
        refraction_wave_put(2u * i + 1u, below, time.simulated, 2.0 * s.spread * max(s.hit_t + below.t, 0.0),
            vec4f(s.transmit_dir, max(w.x, max(w.y, w.z))));
        ray_wave_tag(2u * i + 1u, pcg_hash(state ^ 0x27d4eb2fu));
    }
    s.state = state;
    refraction_sheets[i] = s;
}

/**
 * O fechamento de cada registro: a luz do raio refratado (o fundo com Beer–Lambert pelo comprimento do raio, mais o
 * espalhamento do meio até ele) e a do refletido (o ponto atingido, ou o céu e as fontes vistas), com os pesos da
 * interface, no registro do bloco — o fim (o guia) pelo lobo de mais luz, o albedo dele, a marca de movimento e a de
 * ruído (a interface áspera: a microfaceta de cada lobo é sorteada).
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_sheet_resolve_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = refraction_sheet_slot(gid, nwg);
    if (i == NONE) { return; }
    if (refraction_sheets[i].pixel == NONE) { return; }
    let s = refraction_sheets[i];
    let size = textureDimensions(refraction_request);
    let px = vec2u(s.pixel % size.x, s.pixel / size.x);
    var radiance = s.radiance;
    var moving = select(vec3f(0.0), s.radiance, (s.flags & REFRACTION_SHEET_MOVED) != 0u);
    var end = s.end;
    var width = s.spread * s.hit_t;
    var best = luminance(s.radiance);
    // A luz com ruído: a do lobo refletido quando a névoa do trecho dele foi sorteada.
    var sampled = 0.0;
    // O albedo pela média pesada pela luz de cada parte (como o fechamento da cadeia); sem luz, o do fim.
    var albedo = best * s.albedo;
    var light = best;
    var albedo_best = s.albedo;
    if ((s.flags & REFRACTION_SHEET_DONE) == 0u) {
        // O que sobe pela água até a interface: o fundo (ou o que há além do meio) e a luz espalhada no caminho.
        var rising = vec3f(0.0);
        if ((s.flags & REFRACTION_SHEET_BELOW) != 0u) {
            let found = (s.flags & REFRACTION_SHEET_BELOW_HIT) != 0u;
            let reach = select(REFRACTION_FAR, s.transmit_t, found);
            var seen = vec3f(0.0);
            var seen_albedo = vec3f(1.0);
            var seen_end = refraction_end(s.transmit_origin + s.transmit_dir * REFRACTION_FAR, NONE);
            if (found) {
                let h = ray_wave_entries[2u * i + 1u].hit;
                seen = h.payload.xyz;
                seen_end = refraction_end(s.transmit_origin + s.transmit_dir * s.transmit_t, s.transmit_record);
                if (h.cls != NONE) {
                    let c = ray_wave_entries[2u * i + 1u].closure;
                    seen += clamp(c.transmission_weight, 0.0, 1.0) * scene_ambient(seen_end.xyz);
                    seen_albedo = closure_albedo(c);
                }
            } else {
                seen = scene_environment(s.transmit_dir);
            }
            let kept = select(vec3f(1.0), exp(-s.extinction * reach), s.extinction > vec3f(0.0));
            rising = kept * seen + s.scatter * (vec3f(1.0) - exp(-s.rate * reach));
            let part = s.transmit_weight * rising;
            radiance += part;
            if ((s.flags & (REFRACTION_SHEET_MOVED | REFRACTION_SHEET_BELOW_MOVED)) != 0u) { moving += part; }
            albedo += luminance(part) * seen_albedo;
            light += luminance(part);
            if (luminance(part) > best) {
                best = luminance(part);
                end = seen_end;
                albedo_best = seen_albedo;
                width = s.spread * (s.hit_t + reach);
            }
        }
        if ((s.flags & REFRACTION_SHEET_ABOVE) != 0u) {
            let found = (s.flags & REFRACTION_SHEET_ABOVE_HIT) != 0u;
            var seen = vec3f(0.0);
            var seen_albedo = vec3f(1.0);
            var seen_end = refraction_end(s.reflect_origin + s.reflect_dir * REFRACTION_FAR, NONE);
            if (found) {
                let h = ray_wave_entries[2u * i].hit;
                seen = h.payload.xyz + refraction_sources_seen(s.reflect_origin, s.reflect_dir, s.reflect_t, s.lobe);
                seen_end = refraction_end(s.reflect_origin + s.reflect_dir * s.reflect_t, s.reflect_record);
                if (h.cls != NONE) {
                    let c = ray_wave_entries[2u * i].closure;
                    let through = clamp(c.transmission_weight, 0.0, 1.0);
                    if ((s.flags & REFRACTION_SHEET_ABOVE_SHEET) != 0u) {
                        // Outra onda da folha: o que atravessa ali vale o que sobe pela água neste pixel.
                        let f = refraction_fresnel(abs(dot(s.reflect_dir, h.normal)), 1.0, max(c.transmission_ior, 1.0));
                        seen += through * (1.0 - f) * rising;
                    } else {
                        seen += through * scene_ambient(seen_end.xyz);
                    }
                    seen_albedo = closure_albedo(c);
                }
            } else {
                seen = scene_environment(s.reflect_dir)
                    + refraction_sources_seen(s.reflect_origin, s.reflect_dir, REFRACTION_FAR, s.lobe);
            }
            let part = s.reflect_weight * seen + s.fog;
            radiance += part;
            if ((s.flags & REFRACTION_SHEET_ABOVE_SAMPLED) != 0u) { sampled += luminance(part); }
            if ((s.flags & (REFRACTION_SHEET_MOVED | REFRACTION_SHEET_ABOVE_MOVED)) != 0u) { moving += part; }
            albedo += luminance(part) * seen_albedo;
            light += luminance(part);
            if (luminance(part) > best) {
                end = seen_end;
                albedo_best = seen_albedo;
                width = s.spread * (s.hit_t + select(REFRACTION_FAR, s.reflect_t, found));
            }
        }
    }
    radiance = max(radiance, vec3f(0.0));
    let moved = clamp(luminance(moving) / max(luminance(radiance), 1e-6), 0.0, 1.0);
    // A fração da luz com ruído: toda, na interface áspera (a microfaceta de cada lobo é sorteada).
    var noisy = clamp(sampled / max(luminance(radiance), 1e-6), 0.0, 1.0);
    if ((s.flags & (REFRACTION_SHEET_SAMPLED | REFRACTION_SHEET_DONE)) == REFRACTION_SHEET_SAMPLED) { noisy = 1.0; }
    let request = textureLoad(refraction_request, px, 0);
    refraction_block_set(refraction_blocks_index(px, size), RefractionBlock(vec4f(radiance, 0.0), end,
        vec4f(select(albedo_best, albedo / light, light > 0.0), moved), vec4u(time.frame, px.x | (px.y << 16u), request.x, request.y), noisy, width, 0.0));
}
