// A refração com trabalho fixo por pixel (spec 039 refeita, D1): cada pixel da fila tem `REFRACTION_CHAIN_SLOTS` vagas
// fixas — 0 a reflexão da primeira interface, 1 a transmissão (o canal 0 depois que a dispersão começa), 2 e 3 os
// canais 1 e 2 que a dispersão abre, 4 o lobo menor das interfaces lisas — e cada rodada traça um acerto por vaga viva (`refraction_chain_hit_main`, sem
// material), avalia o material por classe na onda (duas entradas por vaga: o acerto e a dielétrica coincidente) e segue
// (`refraction_chain_follow_main`, com a luz do ponto opaco da passada `refraction_chain_light_main`): na primeira interface, os dois lobos (a reflexão na vaga 0); depois, na interface
// lisa (sem dispersão, ou com ela adiada ou repetida pelos canais abertos), o lobo maior sem sorteio e o menor na vaga 4
// livre (cortado sem ela), senão um lobo pela roleta de Fresnel; a borda que não muda o meio segue reto. O caminho que termina guarda a luz na própria vaga; o
// fechamento por pixel (`refraction_chain_resolve_main`) soma as vagas na ordem delas. Os pixels vão em blocos de
// `REFRACTION_CHAIN_PIXELS`; o número de rodadas e de despachos é fixo. Nenhuma fila, nenhum laço sem teto.
// Limite medido: a vaga da reflexão não abre canais (num meio que dispersa ela segue pelo índice do verde).
// Cada rodada percorre só as vagas vivas: duas listas em pingue-pongue (a corrente e a da rodada seguinte), do tamanho
// das vagas do bloco (nunca estouram); a onda é indexada pela posição na lista corrente.
// Cabeçalho (`refraction_path_queue`): [0] os pixels da fila no quadro; [1] o primeiro pixel do bloco corrente; [2] a
// lista corrente; [3] e [4] as contagens das duas listas; [5] as rodadas feitas no bloco; as listas a partir de
// `REFRACTION_CHAIN_HEADER`.
// Requer: WORKGROUP_SIZE, NONE, REFRACTION_FRAME_COUNT, refraction, refraction_path, refraction_queue_in,
// refraction_frame, refraction_request, REFRACTION_REQUEST_VALID, REFRACTION_REQUEST_REFLECT, refraction_block, ray_volume_begin, ray_wave, RefractionChainState, refraction_paths, refraction_path_queue, refraction_round_count, refraction_radiance_out,
// refraction_hit_out, refraction_hit_previous, refraction_albedo_out, refraction_noise_out, refraction_radiance_previous,
// refraction_albedo_previous, refraction_noise_previous, refraction_blocks,
// refraction_stamps (série por páginas: refraction_stamp_pages, refraction_stamp_clock), refraction_splits,
// refraction_ends, cameras, light_state_read.

/**
 * Vagas por pixel: do perfil do renderizador (`transport.pathSlots`; spec 042, T068), na preparação do kernel — de
 * `REFRACTION_SLOT_LOBE` + 1 até `REFRACTION_ENDS_SLOTS` (as que o registro guardado por pixel comporta).
 */
override REFRACTION_CHAIN_SLOTS: u32 = 8u;

/**
 * O carimbo do pixel `i` (o quadro + 1 do último valor exato, a distância do pedido, a luminância, a energia truncada):
 * zero quando a página dele não é da época corrente da série (spec 037; spec 042, T047).
 */
fn refraction_stamp_get(i: u32) -> vec4u {
    if (refraction_stamp_pages[i] != refraction_stamp_clock.x) { return vec4u(0u); }
    return refraction_stamps[i];
}

/** O registro do bloco `b`: vazio (o quadro 0) quando a página dele não é da época corrente da série. */
fn refraction_block_get(b: u32) -> RefractionBlock {
    var empty: RefractionBlock;
    if (refraction_block_pages[b] != refraction_block_clock.x) { return empty; }
    return refraction_blocks[b];
}

/** Grava o registro `v` do bloco `b` e carimba a página dele com a época corrente. */
fn refraction_block_set(b: u32, v: RefractionBlock) {
    refraction_blocks[b] = v;
    refraction_block_pages[b] = refraction_block_clock.x;
}

/** Grava o carimbo `v` do pixel `i` e carimba a página dele com a época corrente. */
fn refraction_stamp_set(i: u32, v: vec4u) {
    refraction_stamps[i] = v;
    refraction_stamp_pages[i] = refraction_stamp_clock.x;
}
/** As vagas: a reflexão da primeira interface, a transmissão (canal 0 na dispersão), os canais 1 e 2. */
const REFRACTION_SLOT_REFLECT: u32 = 0u;
const REFRACTION_SLOT_MAIN: u32 = 1u;
/**
 * As vagas dos lobos menores das interfaces lisas (da 4 em diante): fora das dos canais da dispersão, tomadas por
 * qualquer caminho do pixel num contador atômico dele (`refraction_chain_spare`; spec 042, R6).
 */
const REFRACTION_SLOT_LOBE: u32 = 4u;
/** Marcas do estado: o caminho tocou algo em movimento; o caminho ainda está na primeira interface (a da câmera). */
const REFRACTION_CHAIN_MOVED: u32 = 1u;
const REFRACTION_CHAIN_CAMERA: u32 = 2u;
/** A dispersão adiada: os canais seguem juntos no verde desde a última interface, até o acerto dizer se se separaram. */
const REFRACTION_CHAIN_SPLIT: u32 = 4u;
/**
 * O caminho passou por um sorteio (a roleta de Fresnel, a microfaceta da interface áspera, a transmissão parcial, a luz
 * escolhida entre muitas): só a luz dele tem ruído a filtrar.
 */
const REFRACTION_CHAIN_SAMPLED: u32 = 16u;
/** O caminho terminou escapando da cena (sem acerto): o fim dele se guarda (`refraction_ends.wgsl`). */
const REFRACTION_CHAIN_ESCAPED: u32 = 32u;
/**
 * O caminho terminou num ponto opaco iluminado (não no limite de interfaces nem num volume): o fim dele se guarda e a
 * luz dele (`opaque`) se recalcula com as luzes mudando (spec 042, T048).
 */
const REFRACTION_CHAIN_OPAQUE: u32 = 64u;
/**
 * A probabilidade mínima de cada lobo na roleta de Fresnel quando os dois levam luz (T075): pela probabilidade de Fresnel,
 * a reflexão de ~4 % ia numa amostra em 25 com o peso 25 — onde ela vê algo claro (o teto 10× mais claro visto pela
 * esfera que dispersa, na `glint`), um vagalume (0,128 % das amostras). Com o piso, o lobo raro pesa até F/0,06: sem viés
 * (o peso divide pela probabilidade usada), com o ruído espalhado em vez de concentrado. Medido na `glint`/`dispersed`:
 * 0,06 → vagalumes 0,032 % (≤ 0,05) e o ruído da esfera 1,83× o sem dispersão (≤ 2, era 1,67); 0,1 → 0,032 % e 2,10×; 0,2
 * → 0,010 % e 3,2×.
 */
const REFRACTION_ROULETTE_FLOOR: f32 = 0.06;
/**
 * A energia mínima (o maior canal do peso desde a câmera: o caminho de um canal da dispersão só tem um) com que o lobo menor de uma interface lisa toma uma vaga
 * (spec 042, T043): abaixo dela ele é truncado. Vale também para o caminho que segue: abaixo dela, termina.
 */
override REFRACTION_MINOR_CUT: f32 = 0.005;
/** α da microfaceta até o qual a interface é lisa (rugosidade 0,1): os lobos seguidos sem sorteio. */
const REFRACTION_SMOOTH_ALPHA: f32 = 0.01;

/** Pixels por bloco (as vagas e a onda de um bloco). */
override REFRACTION_CHAIN_PIXELS: u32 = 65536u;

/** Palavras do cabeçalho; as duas listas das vagas vivas vêm depois e, depois delas, o contador de vagas por pixel. */
const REFRACTION_CHAIN_HEADER: u32 = 8u;

/** Vagas de um bloco (o tamanho de cada lista). */
fn refraction_chain_capacity() -> u32 {
    return REFRACTION_CHAIN_SLOTS * REFRACTION_CHAIN_PIXELS;
}

/** Põe a vaga `s` na lista `list`. */
fn refraction_chain_push(list: u32, s: u32) {
    let k = atomicAdd(&refraction_path_queue[3u + list], 1u);
    atomicStore(&refraction_path_queue[REFRACTION_CHAIN_HEADER + list * refraction_chain_capacity() + k], s);
}

/** A vaga `s` segue viva na rodada seguinte. */
fn refraction_chain_keep(s: u32) {
    refraction_chain_push(1u - atomicLoad(&refraction_path_queue[2]), s);
}

/** A lista corrente e o tamanho dela. */
fn refraction_chain_current() -> u32 {
    return atomicLoad(&refraction_path_queue[2]);
}

fn refraction_chain_live() -> u32 {
    return min(atomicLoad(&refraction_path_queue[3u + refraction_chain_current()]), refraction_chain_capacity());
}

/** A vaga da posição `j` da lista corrente. */
fn refraction_chain_at(j: u32) -> u32 {
    return atomicLoad(&refraction_path_queue[REFRACTION_CHAIN_HEADER
        + refraction_chain_current() * refraction_chain_capacity() + j]);
}

/** Pixels do bloco corrente que existem na fila. */
fn refraction_chain_block() -> u32 {
    let base = refraction_chain_base();
    let count = refraction_chain_pixels();
    return select(0u, min(count - base, REFRACTION_CHAIN_PIXELS), count > base);
}

/** Os pixels da fila no quadro. */
fn refraction_chain_pixels() -> u32 {
    return atomicLoad(&refraction_path_queue[0]);
}

/** O primeiro pixel da fila no bloco corrente. */
fn refraction_chain_base() -> u32 {
    return atomicLoad(&refraction_path_queue[1]);
}

/** O acerto guardado no estado da vaga. */
fn refraction_chain_hit_of(p: RefractionChainState) -> RayHit {
    return RayHit(p.hit_t, p.hit_instance, p.hit_primitive, p.hit_renderable, vec2f(0.0), p.hit_face,
        p.hit_position, p.hit_normal, vec2f(0.0));
}

/** A dielétrica coincidente guardada no estado da vaga (`NONE` sem ela). */
fn refraction_chain_other_of(p: RefractionChainState) -> RayHit {
    var h = ray_miss();
    h.instance = p.other_instance;
    h.face = p.other_face;
    return h;
}

/** O caminho da vaga `p` termina com a luz `radiance` (já com o peso), o fim e o albedo. */
fn refraction_chain_end(p0: RefractionChainState, radiance: vec3f, end: vec4f, albedo: vec3f, moved: bool)
    -> RefractionChainState {
    var p = p0;
    p.alive = 0u;
    p.radiance += radiance;
    p.moving += select(vec3f(0.0), radiance, moved || (p.flags & REFRACTION_CHAIN_MOVED) != 0u);
    p.end = end;
    p.albedo = albedo;
    return p;
}

/** A vaga `p` segue do nó `n` na direção `dir`, com a pilha `stack` e o peso multiplicado por `w`. */
fn refraction_chain_continue(p0: RefractionChainState, n: RefractionNode, dir: vec3f, stack: RefractionStack,
    w: vec3f) -> RefractionChainState {
    var p = p0;
    p.weight *= w;
    p.dir = dir;
    p.stack = stack;
    p.travelled += distance(p0.origin, n.p);
    p.origin = refraction_departure(n.p, n.nf, dir);
    p.side = refraction_side_after(n, dir);
    p.flags &= ~(REFRACTION_CHAIN_CAMERA | REFRACTION_CHAIN_SPLIT);
    // O lobo do nó: delta até quem cria o ramo dizer outra coisa (o refletido de uma interface áspera).
    p.lobe = 0.0;
    return p;
}

// ---- Os blocos ----

/** O começo do quadro: os pixels da fila e o bloco antes do primeiro. */
@compute @workgroup_size(1)
fn refraction_chain_reset_main() {
    atomicStore(&refraction_path_queue[0], textureLoad(refraction_frame, vec2u(REFRACTION_FRAME_COUNT, 0u), 0).x);
    // O complemento de dois (−N em u32) sem a subtração, que o avaliador de constantes do naga recusa por transbordar.
    atomicStore(&refraction_path_queue[1], ~REFRACTION_CHAIN_PIXELS + 1u);
    atomicStore(&refraction_round_count[0], 0u);
    atomicStore(&refraction_ends[3], 0u);
}

/** O bloco seguinte, com as listas vazias. */
@compute @workgroup_size(1)
fn refraction_chain_chunk_main() {
    atomicStore(&refraction_path_queue[1], atomicLoad(&refraction_path_queue[1]) + REFRACTION_CHAIN_PIXELS);
    atomicStore(&refraction_path_queue[2], 0u);
    atomicStore(&refraction_path_queue[3], 0u);
    atomicStore(&refraction_path_queue[4], 0u);
    atomicStore(&refraction_path_queue[5], 0u);
}

/**
 * O fim de uma rodada: a lista seguinte vira a corrente, e a outra fica vazia. Com vaga viva para a rodada seguinte, as
 * rodadas feitas no bloco vão à contagem do quadro (`refraction_round_count`: a maior entre os blocos) — o estágio a lê
 * de volta e despacha só as rodadas que os caminhos usam.
 */
@compute @workgroup_size(1)
fn refraction_chain_swap_main() {
    let next = 1u - atomicLoad(&refraction_path_queue[2]);
    atomicStore(&refraction_path_queue[2], next);
    atomicStore(&refraction_path_queue[3u + (1u - next)], 0u);
    let done = atomicAdd(&refraction_path_queue[5], 1u) + 1u;
    if (atomicLoad(&refraction_path_queue[3u + next]) > 0u) { atomicMax(&refraction_round_count[0], done); }
}

/**
 * As vagas dos pixels do bloco: a da transmissão viva no raio da câmera do pixel (do plano próximo, com a pilha da
 * câmera e a absorção desde o plano próximo), as outras vazias. Os grupos percorrem os pixels em passo de grade.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_roots_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let base = refraction_chain_base();
    let size = textureDimensions(refraction_queue_in);
    let block = refraction_chain_block();
    let leads = textureLoad(refraction_frame, vec2u(REFRACTION_FRAME_COUNT, 0u), 0).y;
    for (var i = gid.x; i < block; i += nwg.x * WORKGROUP_SIZE) {
        let q = base + i;
        var p: RefractionChainState;
        p.alive = 0u;
        p.weight = vec3f(0.0);
        p.radiance = vec3f(0.0);
        p.truncated = vec3f(0.0);
        p.moving = vec3f(0.0);
        p.albedo = vec3f(1.0);
        p.end = refraction_end(vec3f(0.0), NONE);
        p.channel = -1;
        p.interfaces = 0u;
        p.flags = 0u;
        p.replay = 0u;
        p.lobe = 0.0;
        p.opaque = vec3f(0.0);
        p.lit_weight = vec3f(0.0);
        p.pixel = NONE;
        // As outras vagas do pixel só marcadas vazias (o estado inteiro tem centenas de bytes).
        for (var k = 0u; k < REFRACTION_CHAIN_SLOTS; k++) {
            if (k != REFRACTION_SLOT_MAIN) { refraction_paths[REFRACTION_CHAIN_SLOTS * i + k].pixel = NONE; }
        }
        // Nenhuma vaga de lobo menor tomada ainda neste pixel.
        atomicStore(&refraction_path_queue[refraction_chain_pool(i)], 0u);
        // A fila: os representantes do começo para a frente, os outros pixels do fim para trás (`refraction_queue.wgsl`).
        let at = select(size.x * size.y - 1u - (q - leads), q, q < leads);
        let pixel = textureLoad(refraction_queue_in, vec2u(at % size.x, at / size.x), 0).x;
        let px = vec2u(pixel % size.x, pixel / size.x);
        let ray = camera_ray(active_camera.slot, vec2f(px) + 0.5, vec2f(size));
        // O raio começa pouco antes da interface pedida no pixel (a distância dela no pedido; a margem cobre a diferença
        // entre a malha desenhada e a superfície que a marcha acha): o espaço vazio até ela não é atravessado.
        let request = textureLoad(refraction_request, px, 0);
        var start = ray.near;
        if ((request.y & REFRACTION_REQUEST_VALID) != 0u) {
            let d = bitcast<f32>(request.x);
            start = max(ray.near, d - max(0.01, 0.02 * d));
        }
        p.pixel = pixel;
        p.alive = 1u;
        // O ângulo do pixel (entre os raios dele e do vizinho): a medida da separação dos canais da dispersão.
        let side = camera_ray(active_camera.slot, vec2f(px) + vec2f(1.5, 0.5), vec2f(size));
        p.spread = length(side.dir - ray.dir);
        p.travelled = start;
        p.origin = ray.origin + ray.dir * start;
        p.dir = ray.dir;
        p.side = -1;
        p.state = refraction_seed(pixel, time.frame);
        p.flags = REFRACTION_CHAIN_CAMERA;
        p.stack = refraction_camera_stack();
        // A absorção desde o plano próximo da câmera (dentro de um meio, ela conta desde ali) até o começo do raio.
        p.weight = refraction_absorb(vec3f(1.0), refraction_current(p.stack), start);
        if ((request.y & REFRACTION_REQUEST_REFLECT) != 0u) {
            // O pedido de reflexo de um opaco liso (spec 011, T114): o caminho parte da superfície do pixel na direção
            // refletida que o desenho gravou, já depois da primeira superfície (o trecho tem a névoa dos caminhos, e a
            // interface que ele achar segue o lobo maior com o menor na vaga 4). O peso é 1: o do lobo fica com a
            // composição (`reflectance`).
            let d = bitcast<f32>(request.x);
            let dir = oct_unpack(request.z);
            p.travelled = d;
            p.origin = refraction_departure(ray.origin + ray.dir * d, oct_unpack(request.w), dir);
            p.dir = dir;
            p.flags = 0u;
            p.weight = vec3f(1.0);
        }
        refraction_paths[REFRACTION_CHAIN_SLOTS * i + REFRACTION_SLOT_MAIN] = p;
        refraction_chain_push(0u, REFRACTION_CHAIN_SLOTS * i + REFRACTION_SLOT_MAIN);
    }
}

// ---- Uma rodada ----

/** O acerto seguinte da vaga da posição `j` da lista e a dielétrica coincidente, na onda (entradas 2j e 2j + 1). */
fn refraction_chain_hit_one(j: u32) {
    ray_volume_begin();
    let s = refraction_chain_at(j);
    let origin = refraction_paths[s].origin;
    let dir = refraction_paths[s].dir;
    let hit = refraction_scene_hit(origin, dir, REFRACTION_FAR, refraction_paths[s].side);
    refraction_paths[s].hit_t = hit.t;
    refraction_paths[s].hit_instance = hit.instance;
    refraction_paths[s].hit_face = hit.face;
    refraction_paths[s].hit_renderable = hit.renderable;
    refraction_paths[s].hit_primitive = hit.primitive;
    refraction_paths[s].hit_position = hit.position;
    refraction_paths[s].hit_normal = hit.normal;
    refraction_paths[s].other_instance = NONE;
    if (hit.instance == NONE) {
        ray_wave_put_empty(2u * j, vec4f(0.0));
        ray_wave_put_empty(2u * j + 1u, vec4f(0.0));
        return;
    }
    // A largura do cone no acerto: a amostra cobre o bloco 2 × 2 do pixel (o ângulo dele vezes dois, pelo caminho desde a
    // câmera; aberto pelas lentes de água no caminho, `refraction_chain_follow_one`) — o material se filtra nela.
    let width = 2.0 * refraction_paths[s].spread * max(refraction_paths[s].travelled + hit.t, 0.0);
    // A direção do raio e a fração do pixel que a vaga carrega (o maior canal do peso) na carga, e o estado do sorteio na
    // etiqueta: a luz do ponto opaco (`refraction_chain_light_main`).
    let weight = refraction_paths[s].weight;
    refraction_wave_put(2u * j, hit, time.simulated, width, vec4f(dir, max(weight.x, max(weight.y, weight.z))));
    ray_wave_tag(2u * j, refraction_paths[s].state);
    let other = refraction_coincident(origin, dir, hit);
    refraction_paths[s].other_instance = other.instance;
    refraction_paths[s].other_face = other.face;
    if (other.instance == NONE) {
        ray_wave_put_empty(2u * j + 1u, vec4f(0.0));
    } else {
        refraction_wave_put(2u * j + 1u, other, time.simulated, width, vec4f(1.0));
    }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_hit_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let n = refraction_chain_live();
    for (var j = gid.x; j < n; j += nwg.x * WORKGROUP_SIZE) { refraction_chain_hit_one(j); }
}

/**
 * A luz do ponto opaco atingido por cada vaga da rodada (spec 034 T078), depois do material avaliado na onda e antes da
 * continuação: a mesma escolha de `refraction_takes_interface` pelo mesmo sorteio (o estado na etiqueta do registro) e,
 * no ponto opaco, `refraction_shade` gravada na carga do registro (rgb; w, a marca da sombra que se moveu). Só a onda e
 * as luzes: a continuação não liga a estrutura para a luz indireta nem os contribuintes da luz (a GI, as cáusticas) —
 * cada kernel cabe no que o adaptador concede por estágio.
 */
fn refraction_chain_light_one(i: u32) {
    let h = ray_wave_entries[i].hit;
    if (h.cls == NONE) { return; }
    let c = ray_wave_entries[i].closure;
    var state = h.ray;
    var lit = vec4f(0.0);
    if (!refraction_takes_interface(c, &state)) {
        var hit = ray_miss();
        hit.position = h.position;
        hit.normal = h.normal;
        lit = refraction_shade(c, hit, -h.payload.xyz, state, h.payload.w);
    }
    ray_wave_entries[i].hit.payload = lit;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_light_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    // Os registros da rodada: o acerto de cada vaga no índice par (o ímpar é a dielétrica coincidente).
    let n = (atomicLoad(&ray_wave_counts[0]) + 1u) / 2u;
    for (var j = gid.x; j < n; j += nwg.x * WORKGROUP_SIZE) { refraction_chain_light_one(2u * j); }
}

/**
 * A dispersão começa no nó `n` (os índices por canal dos dois lados, a microfaceta): a transmissão de cada canal na vaga
 * dele (o canal 0 na vaga `s` da transmissão, os outros nas vagas 2 e 3 do pixel), com o peso `w` vezes a transmitância
 * do canal dividido por `share` (a probabilidade da escolha da transmissão).
 */
fn refraction_chain_disperse(p: RefractionChainState, s: u32, n: RefractionNode, f: vec3f, share: f32) {
    let first = s - (s % REFRACTION_CHAIN_SLOTS);
    let after = refraction_after_node(p.stack, n);
    for (var k = 0; k < 3; k++) {
        let t = refraction_transmit(p.dir, n.m, n.ns, n.nf, n.ior_before[k], n.ior_next[k], n.alpha);
        var w = vec3f(0.0);
        w[k] = (1.0 - f[k]) * t.weight / share;
        var c = refraction_chain_continue(p, n, t.dir, after, w);
        c.channel = k;
        c.radiance = vec3f(0.0);
        c.moving = vec3f(0.0);
        c.truncated = vec3f(0.0);
        c.lit_weight = vec3f(0.0);
        // O mesmo sorteio nos três canais: as mesmas escolhas de lobo (a fração refletida quase não muda com a cor) — a
        // cor só aparece onde as direções se separam, não como ruído de escolhas independentes. Cada canal segue sem viés.
        c.state = p.state;
        c.alive = select(0u, 1u, t.weight > 0.0);
        // O canal sem transmissão não ocupa a vaga dele (a vaga vazia não disputa o fim do pixel).
        if (k != 0 && c.alive == 0u) { continue; }
        let at = select(first + 1u + u32(k), s, k == 0);
        if (k == 0) {
            // A vaga da transmissão guarda a luz que o caminho já somou.
            c.radiance = p.radiance;
            c.moving = p.moving;
            c.truncated = p.truncated;
            c.lit_weight = p.lit_weight;
        }
        refraction_paths[at] = c;
        if (c.alive != 0u) { refraction_chain_keep(at); }
    }
}

/**
 * O estado do sorteio na interface em que a dispersão adiada começa, pelo pixel e pelo quadro: nas interfaces que o
 * verde resolve sem sorteio do lobo, o vermelho e o azul fazem ao repeti-las os mesmos sorteios do nó (a transmissão
 * parcial, a microfaceta) — a cor só aparece onde as direções se separam.
 */
fn refraction_chain_split_state(pixel: u32) -> u32 {
    return pcg_hash(refraction_seed(pixel, time.frame) ^ 0x9e3779b9u);
}

/**
 * O estado do sorteio do canal `channel` aberto, depois das interfaces que o verde resolveu sem sorteio: daí em diante
 * (a roleta de Fresnel, a interface áspera) cada canal sorteia por si — com o mesmo sorteio nos três, a escolha de um
 * lobo valia para a luminância inteira (medido na `dispersed`: o ruído da esfera 2,02× o sem dispersão, contra 1,8×
 * com os sorteios independentes).
 */
fn refraction_chain_channel_state(state: u32, channel: i32) -> u32 {
    return pcg_hash(state ^ (0x85ebca6bu * u32(channel + 1)));
}

/**
 * Marca a continuação `c` da vaga `s` (a transmissão do verde com os três canais) como dispersão adiada, quando `on`, e
 * grava o registro dela (`refraction_splits[s]`): o ponto de partida, o lado, as direções do vermelho e do azul e o peso
 * dos canais na interface; o ângulo entre os canais e o afastamento deles (ainda nenhum); as interfaces resolvidas desde
 * ela (ainda nenhuma).
 */
fn refraction_chain_split(c0: RefractionChainState, s: u32, on: bool, red: vec3f, blue: vec3f) -> RefractionChainState {
    var c = c0;
    if (!on) { return c; }
    c.flags |= REFRACTION_CHAIN_SPLIT;
    // O sorteio recomeça aqui num estado que só depende do pixel e do quadro: o vermelho e o azul, se a dispersão se
    // abrir, partem desta interface com o mesmo (`refraction_chain_open`).
    c.state = refraction_chain_split_state(c.pixel);
    refraction_splits[s] = RefractionSplit(c.origin, c.side, red, length(red - blue), blue, 0.0, c.weight, 0u, c.stack);
    return c;
}

/**
 * A dispersão adiada segue na continuação `c` da vaga `s` por uma interface sem se abrir: o ângulo entre os canais é o
 * de antes vezes o ganho da interface (`gain`) mais o que ela própria separa (`extra`), e a interface conta nas
 * resolvidas desde o começo (`steps`, nos 16 bits de baixo: as que o vermelho e o azul repetem se a dispersão se abrir)
 * e, enquanto todas desde o começo foram resolvidas sem sorteio (`exact`), nas primeiras sem sorteio (os 16 de cima).
 */
fn refraction_chain_carry(c0: RefractionChainState, s: u32, gain: f32, extra: f32, exact: bool)
    -> RefractionChainState {
    var c = c0;
    c.flags |= REFRACTION_CHAIN_SPLIT;
    refraction_splits[s].angle = refraction_splits[s].angle * gain + extra;
    let steps = refraction_splits[s].steps;
    let leading = (steps >> 16u) == (steps & 0xFFFFu);
    refraction_splits[s].steps = steps + 1u + select(0u, 0x10000u, exact && leading);
    return c;
}

/**
 * O quanto uma interface amplia o ângulo entre dois raios vizinhos, da direção `d_in` à `d_out` pela normal `nf`: na
 * refração, a derivada da lei de Snell (tan θt / tan θi); rente à superfície, a saída abre o ângulo (o teto 10).
 */
fn refraction_spread_gain(d_in: vec3f, d_out: vec3f, nf: vec3f) -> f32 {
    let ci = abs(dot(d_in, nf));
    let co = abs(dot(d_out, nf));
    let si = sqrt(max(1.0 - ci * ci, 0.0));
    let so = sqrt(max(1.0 - co * co, 0.0));
    if (co < 1e-3) { return 10.0; }
    if (si < 1e-3) { return 1.5; }
    return clamp((so * ci) / (si * co), 0.0, 10.0);
}

/**
 * A dispersão adiada se abre (a vaga `s` da transmissão): o vermelho e o azul partem da interface em que ela começou, nas
 * vagas dos canais, e esta segue só com o verde. Os dois repetem o trecho que o verde já percorreu com os três canais
 * (`replay`, como `RefractionSplit.steps`: as interfaces resolvidas nele e, delas, as primeiras sem sorteio), com o
 * estado do sorteio do começo: as mesmas escolhas do verde. Nesse trecho, o que o verde já somou pelos três canais na
 * direção dele — o brilho das luzes nas interfaces, a luz espalhada no meio e, nas interfaces sem sorteio, o lobo menor
 * (na vaga 4) — não entra de novo por eles.
 */
fn refraction_chain_open(p0: RefractionChainState, s: u32) -> RefractionChainState {
    var p = p0;
    p.flags &= ~REFRACTION_CHAIN_SPLIT;
    let first = s - (s % REFRACTION_CHAIN_SLOTS);
    let split = refraction_splits[s];
    for (var k = 0; k < 2; k++) {
        var c = p;
        c.channel = select(2, 0, k == 0);
        c.origin = split.origin;
        c.side = split.side;
        c.dir = select(split.blue, split.red, k == 0);
        c.stack = split.stack;
        c.travelled = p.travelled;
        var w = vec3f(0.0);
        w[c.channel] = split.weight[c.channel];
        c.weight = w;
        c.radiance = vec3f(0.0);
        c.moving = vec3f(0.0);
        c.truncated = vec3f(0.0);
        c.lit_weight = vec3f(0.0);
        // O mesmo sorteio do verde nas interfaces que ele resolveu sem sorteio do lobo desde o começo da dispersão.
        c.state = refraction_chain_split_state(p.pixel);
        c.replay = split.steps;
        if ((c.replay >> 16u) == 0u) { c.state = refraction_chain_channel_state(c.state, c.channel); }
        c.alive = 1u;
        c.flags &= ~REFRACTION_CHAIN_CAMERA;
        let at = first + 2u + u32(k);
        refraction_paths[at] = c;
        refraction_chain_keep(at);
    }
    p.channel = 1;
    p.weight = vec3f(0.0, p.weight.y, 0.0);
    return p;
}

/**
 * A gota de água na interface resolvida agora (`refraction_wet_curvature`, κ = 1/R da calota) é uma lente: os raios do
 * cone do pixel, de largura w ali, saem dela com o ângulo entre eles aberto por w (n − 1) κ (a lente fina plano-convexa
 * de distância focal R / (n − 1)) — o fundo visto por ela é a imagem invertida e reduzida de uma área grande, e a
 * amostra de um raio por pixel nele serrilha. O cone segue com o ângulo aberto e a mesma largura na lente (o caminho
 * desde a câmera virtual: `travelled` refeito por ela), e os acertos depois dela filtram o material e a película na
 * largura dele (`refraction_chain_hit_one`, `refraction_wet_footprint`).
 */
fn refraction_chain_lens(p: ptr<function, RefractionChainState>) {
    if (refraction_wet_curvature <= 0.0) { return; }
    let along = (*p).travelled + (*p).hit_t;
    let w = (*p).spread * along;
    let spread = (*p).spread + w * (REFRACTION_WATER_IOR - 1.0) * refraction_wet_curvature;
    // `travelled` mais o trecho até a lente (somado ao seguir) dá a largura w ali com o ângulo novo.
    (*p).travelled = w / spread - (*p).hit_t;
    (*p).spread = spread;
}

/** O índice de refração da água das gotas sobre os sólidos (a lente de `refraction_chain_lens`). */
const REFRACTION_WATER_IOR: f32 = 1.333;

/** A continuação da vaga da posição `j` da lista: o nó do acerto pelos fechamentos da onda e o passo. */
fn refraction_chain_follow_one(j: u32) {
    ray_volume_begin();
    let s = refraction_chain_at(j);
    var p = refraction_paths[s];
    var state = p.state;
    var c2 = closure_zero();
    if (p.other_instance != NONE) { c2 = ray_wave_entries[2u * j + 1u].closure; }
    // A área da amostra no acerto: o traçado tem uma amostra por bloco 2 × 2 (a distância entre elas, dois pixels), a
    // largura dela é a de quatro — o ângulo do pixel vezes o caminho desde a câmera.
    refraction_wet_footprint = 4.0 * p.spread * (p.travelled + p.hit_t);
    refraction_lobe_from = p.lobe;
    var n = refraction_node_at(p.origin, p.dir, refraction_chain_hit_of(p), ray_wave_entries[2u * j].closure,
        refraction_chain_other_of(p), c2, p.stack, p.channel, p.interfaces, &state, ray_wave_entries[2u * j].hit.payload);
    refraction_chain_lens(&p);
    // A dispersão adiada: no fim do caminho, os canais se abrem se o afastamento deles (o acumulado mais o ângulo vezes
    // este trecho; sem acerto, só o ângulo) passa do pixel (o ângulo do pixel vezes a distância desde a câmera) — numa
    // gota eles caem no mesmo pixel (branca), num prisma não; numa interface em que um canal não passa (a reflexão
    // total dele), também. Senão, o trecho soma ao afastamento e ela segue.
    if ((p.flags & REFRACTION_CHAIN_SPLIT) != 0u) {
        var open = false;
        let angle = refraction_splits[s].angle;
        let offset = refraction_splits[s].offset;
        if (n.done) {
            let t = p.hit_t;
            open = angle >= p.spread;
            if (p.hit_instance != NONE) {
                open = offset + angle * t >= p.spread * (p.travelled + t);
            }
        } else if (n.disperse) {
            // Um canal que não passa só abre os canais se a diferença entre os ângulos críticos deles se resolve no pixel
            // (meio pixel: um quarto do cone, que é o ângulo entre amostras vizinhas, a dois pixels): com o cone mais
            // aberto que isso (a espuma: cada bolha é uma lente), parte dele passa e parte volta em todos os canais.
            open = refraction_chain_critical_gap(n) >= 0.25 * p.spread && !refraction_chain_passes_all(p, n);
        }
        // Abrir pede as vagas dos canais livres: senão, juntos.
        if (open && refraction_chain_channels_free(s)) {
            p = refraction_chain_open(p, s);
            // Os canais se abriram: o nó de novo, agora só no verde.
            state = p.state;
            n = refraction_node_at(p.origin, p.dir, refraction_chain_hit_of(p), ray_wave_entries[2u * j].closure,
                refraction_chain_other_of(p), c2, p.stack, p.channel, p.interfaces, &state, ray_wave_entries[2u * j].hit.payload);
        } else if (!n.done) {
            refraction_splits[s].offset = offset + angle * p.hit_t;
        }
    }
    let carry = (p.flags & REFRACTION_CHAIN_SPLIT) != 0u;
    // O canal aberto ainda repete o trecho que o verde percorreu com os três canais (`refraction_chain_open`) e, nele,
    // as primeiras interfaces que o verde resolveu sem sorteio.
    let replaying = (p.replay & 0xFFFFu) > 0u;
    let replaying_exact = (p.replay >> 16u) > 0u;
    var extra = 0.0;
    // Os sorteios do nó: a transmissão parcial (opaco ou interface), a microfaceta áspera e, no ponto opaco, a luz
    // escolhida entre mais que as exatas.
    let closure = ray_wave_entries[2u * j].closure;
    let partial = closure.transmission_weight > 0.0 && closure.transmission_weight < 1.0;
    let rough = !n.done && !n.passes && n.alpha > REFRACTION_SMOOTH_ALPHA;
    let many_lights = n.done && p.hit_instance != NONE && refraction.light_count > RAY_EXACT_LIGHTS;
    if (partial || rough || many_lights) { p.flags |= REFRACTION_CHAIN_SAMPLED; }
    let segment = refraction_current(p.stack);
    // As luzes de área vistas neste trecho antes do acerto (spec 042, G3: a fonte na frente de um objeto; a do escape
    // vem com o fim do caminho), com o peso de antes dele e o meio até o acerto. O trecho da câmera fica de fora, como o
    // desenho, que não mostra a fonte.
    if (p.hit_instance != NONE && (p.flags & REFRACTION_CHAIN_CAMERA) == 0u && !replaying) {
        let seen = refraction_sources_seen(p.origin, p.dir, p.hit_t, p.lobe);
        if (any(seen > vec3f(0.0))) { p.radiance += p.weight * n.through * seen; }
    }
    // A luz das fontes espalhada no meio ao longo deste trecho (T067e), com o peso de antes dele.
    if (any(refraction_medium_scatter(segment) > vec3f(0.0))) {
        let reach = select(p.hit_t, REFRACTION_FAR, p.hit_instance == NONE);
        let scattered = refraction_inscatter(segment, p.origin, p.dir, reach, &state);
        if (!replaying) { p.radiance += p.weight * scattered; }
        p.flags |= REFRACTION_CHAIN_SAMPLED;
    }
    if ((p.flags & REFRACTION_CHAIN_CAMERA) == 0u) {
        // A névoa no trecho depois da primeira interface (T075): a do trecho da câmera vem dos froxels na composição.
        let fog_reach = select(p.hit_t, REFRACTION_FOG_REACH, p.hit_instance == NONE);
        let fog_light = refraction_fog_inscatter(segment, p.origin, p.dir, fog_reach, &state);
        if (any(fog_light > vec3f(0.0)) && !replaying) {
            p.radiance += p.weight * fog_light;
            p.flags |= REFRACTION_CHAIN_SAMPLED;
        }
        p.weight *= ray_media_transmittance(p.origin, p.dir, fog_reach);
    }
    p.weight *= n.through;
    p.state = state;
    if (n.moved) { p.flags |= REFRACTION_CHAIN_MOVED; }
    if (n.done) {
        p.truncated += p.weight * n.truncated;
        // A luz que a sombra de quem se moveu tapa conta como mudança, além da que sobra no ponto.
        p.moving += p.weight * n.blocked;
        if (p.hit_instance == NONE) { p.flags |= REFRACTION_CHAIN_ESCAPED; }
        if (p.hit_instance != NONE && n.truncated == 0.0 && !n.vol) {
            p.flags |= REFRACTION_CHAIN_OPAQUE;
            p.opaque = p.weight * n.radiance;
        }
        refraction_paths[s] = refraction_chain_end(p, p.weight * n.radiance, n.end, n.albedo, false);
        return;
    }
    p.interfaces = n.interfaces;
    // A interface áspera (spec 042, R5): o lobo refletido dela e a luz das fontes com tamanho amostrada aqui, com o peso
    // da amostragem; o ramo refletido leva o lobo e a fonte que ele atingir entra com o peso do ramo.
    var lobe = 0.0;
    // Toda interface com rugosidade (também a lisa da água e do vidro, de α pequeno): a luz das fontes com tamanho
    // amostrada aqui com o peso da amostragem, e o ramo refletido leva o lobo. A interface sem rugosidade (o espelho
    // perfeito, a parede fina) fica toda com o ramo.
    if (!n.done && !n.passes && n.alpha > 0.0) {
        lobe = light_lobe_solid_angle(vec2f(n.alpha), abs(dot(n.ns, p.dir)));
        if (!replaying) {
            let direct = refraction_direct_sources(n.p, n.nf, n.ns, -p.dir, n.alpha, n.ior_before.y, n.ior_next.y, lobe,
                pcg_hash(state ^ 0x51ed270bu));
            p.radiance += p.weight * direct.xyz;
            p.moving += p.weight * direct.w;
            // O vértice de religação da vaga (spec 042, T048): o nó de maior peso, no estado dela; o fechamento o leva
            // ao registro do pixel, e a luz dele se recalcula com as luzes mudando.
            if (luminance(p.weight) > luminance(p.lit_weight)) {
                p.lit_p = n.p;
                p.lit_nf = oct_pack(n.nf);
                p.lit_ns = oct_pack(n.ns);
                p.lit_v = oct_pack(-p.dir);
                p.lit_shape = vec4f(n.alpha, lobe, n.ior_before.y, n.ior_next.y);
                p.lit_weight = p.weight;
                p.lit_light = p.weight * direct.xyz;
            }
        }
    }
    if (n.passes) {
        let camera = p.flags & REFRACTION_CHAIN_CAMERA;
        // A passagem não espalha: o lobo do nó anterior segue.
        let lobe_before = p.lobe;
        p = refraction_chain_continue(p, n, p.dir, refraction_after_node(p.stack, n), vec3f(1.0));
        p.lobe = lobe_before;
        p.flags |= camera;
        if (carry) { p.flags |= REFRACTION_CHAIN_SPLIT; }
        refraction_paths[s] = p;
        refraction_chain_keep(s);
        return;
    }
    p.replay -= select(0u, 1u, replaying) + select(0u, 0x10000u, replaying_exact);
    // Além das interfaces sem sorteio, cada canal com o próprio sorteio (`refraction_chain_channel_state`).
    if (replaying_exact && (p.replay >> 16u) == 0u) { p.state = refraction_chain_channel_state(p.state, p.channel); }
    let after = refraction_after_node(p.stack, n);
    let camera = (p.flags & REFRACTION_CHAIN_CAMERA) != 0u;
    // Os lobos: a reflexão e a transmissão (com dispersão, por canal).
    var f = vec3f(n.p_reflect);
    var reflect_dir = n.reflect_dir;
    var reflect_weight = n.reflect_weight;
    var transmit_dir = n.transmit_dir;
    var transmit_weight = n.transmit_weight;
    var disperse = n.disperse;
    var p_single = n.p_reflect;
    var split = false;
    var split_red = vec3f(0.0);
    var split_blue = vec3f(0.0);
    if (disperse) {
        let cos_m = dot(-p.dir, n.m);
        f = vec3f(
            refraction_fresnel(cos_m, n.ior_before.x, n.ior_next.x),
            refraction_fresnel(cos_m, n.ior_before.y, n.ior_next.y),
            refraction_fresnel(cos_m, n.ior_before.z, n.ior_next.z),
        );
        let r = refraction_reflect(p.dir, n.m, n.ns, n.nf, n.alpha);
        reflect_dir = r.dir;
        reflect_weight = f * r.weight;
        // A dispersão adiada (na vaga da transmissão): os três canais seguem juntos na direção do verde, com o peso de
        // cada um, até o fim do caminho, que decide se eles se separaram mais que o pixel — então o vermelho e o azul
        // partem da interface em que ela começou, nas vagas deles (`refraction_chain_open`).
        let tr = refraction_transmit(p.dir, n.m, n.ns, n.nf, n.ior_before.x, n.ior_next.x, n.alpha);
        let tg = refraction_transmit(p.dir, n.m, n.ns, n.nf, n.ior_before.y, n.ior_next.y, n.alpha);
        let tb = refraction_transmit(p.dir, n.m, n.ns, n.nf, n.ior_before.z, n.ior_next.z, n.alpha);
        if (s % REFRACTION_CHAIN_SLOTS == REFRACTION_SLOT_MAIN && tr.weight > 0.0 && tg.weight > 0.0 && tb.weight > 0.0) {
            disperse = false;
            // Já adiada desde uma interface anterior: esta só soma ao ângulo entre os canais.
            if (carry) {
                extra = length(tr.dir - tb.dir);
            } else {
                split = true;
                split_red = tr.dir;
                split_blue = tb.dir;
            }
            transmit_dir = tg.dir;
            transmit_weight = (vec3f(1.0) - f) * vec3f(tr.weight, tg.weight, tb.weight);
            p_single = (f.x + f.y + f.z) / 3.0;
        } else if (s % REFRACTION_CHAIN_SLOTS != REFRACTION_SLOT_MAIN && n.alpha <= REFRACTION_SMOOTH_ALPHA) {
            // A vaga que não abre canais (a da reflexão da primeira interface, a do lobo menor) numa interface lisa do
            // meio que dispersa: os três canais juntos pelo índice do verde (o limite medido), com os lobos sem
            // sorteio como no meio sem dispersão — pela roleta, o lobo menor dentro do vidro saía em grão.
            disperse = false;
            transmit_dir = tg.dir;
            transmit_weight = (vec3f(1.0) - f) * tg.weight;
        }
    }
    let reflection_slot = s - (s % REFRACTION_CHAIN_SLOTS) + REFRACTION_SLOT_REFLECT;
    if (camera && s % REFRACTION_CHAIN_SLOTS == REFRACTION_SLOT_MAIN) {
        // A primeira interface: os dois lobos — a reflexão na vaga dela, a transmissão segue nesta.
        var r = refraction_chain_continue(p, n, reflect_dir, p.stack, reflect_weight);
        r.radiance = vec3f(0.0);
        r.moving = vec3f(0.0);
        r.truncated = vec3f(0.0);
        r.lit_weight = vec3f(0.0);
        r.state = pcg_hash(p.state ^ 0x68bc21ebu);
        r.alive = 1u;
        r.lobe = lobe;
        if (any(reflect_weight > vec3f(0.0))) {
            refraction_paths[reflection_slot] = r;
            refraction_chain_keep(reflection_slot);
        }
        if (disperse) {
            refraction_chain_disperse(p, s, n, f, 1.0);
            return;
        }
        if (all(transmit_weight <= vec3f(0.0))) {
            refraction_paths[s] = refraction_chain_end(p, vec3f(0.0), n.end, vec3f(1.0), false);
            return;
        }
        refraction_paths[s] = refraction_chain_split(refraction_chain_continue(p, n, transmit_dir, after, transmit_weight),
            s, split, split_red, split_blue);
        refraction_chain_keep(s);
        return;
    }
    // Depois da primeira interface. Na interface lisa (a água, o vidro; α ≤ `REFRACTION_SMOOTH_ALPHA`) as direções dos
    // lobos são exatas: sem sorteio, o caminho segue o de mais energia com o peso exato (na reflexão total, a própria
    // reflexão) e o menor vai à vaga 4 do pixel, se livre (`refraction_chain_spare`). Sem dispersão e sem vaga, ele é
    // cortado (a energia dele conta como truncada — escolha do usuário pela variante A recomendada pelo agente, 2026-10-29 — sem ficar claro na proposta que ela cortava o lobo menor sem vaga: sem o ruído da escolha nem os vagalumes, ao
    // preço do lobo menor além das vagas). Com a dispersão adiada é o mesmo enquanto o lobo menor tem a vaga (os três
    // canais seguem juntos pelo índice do verde, e o lobo menor vai à vaga 4 com os três): pela roleta, o verde e depois
    // o vermelho e o azul, ao repetir o trecho, escolhiam cada um o seu lobo — pontos verdes e rosa no vidro liso que
    // dispersa, e o fim do caminho pulava de um quadro para o outro (a reconstrução lia cena mudada e o filtro temporal
    // recomeçava: o grão não sumia com a imagem parada). O canal aberto que repete essas interfaces do verde
    // (`replaying_exact`) segue o lobo maior; o menor já foi pelos três canais. Na interface áspera, com a dispersão
    // adiada sem a vaga 4 (cortar ali somava 3,7 pontos ao erro da `dispersed`), aberta além do trecho sem sorteio, ou
    // começando nesta interface sem todos os canais passarem, um lobo pela roleta de Fresnel (sem viés; cada canal
    // aberto com o próprio sorteio), com a probabilidade de cada lobo de ao menos `REFRACTION_ROULETTE_FLOOR` quando os dois
    // levam luz.
    // A regra de vagas (spec 042, R6): nenhum lobo delta por sorteio. A interface lisa em que a dispersão começa sem
    // todos os canais passarem abre os canais sem roleta — a reflexão vai à vaga do lobo menor, se livre, ou é cortada
    // (truncada); com a reflexão total de todos os canais, segue a reflexão pela regra da interface lisa.
    let smooth_node = n.alpha <= REFRACTION_SMOOTH_ALPHA;
    if (disperse && smooth_node && s % REFRACTION_CHAIN_SLOTS == REFRACTION_SLOT_MAIN
        && refraction_chain_channels_free(s) && any(f < vec3f(1.0 - 1e-6))) {
        if (any(reflect_weight > vec3f(0.0))) {
            let spare = refraction_chain_spare(s);
            if (spare != NONE) {
                var o = refraction_chain_continue(p, n, reflect_dir, p.stack, reflect_weight);
                o.radiance = vec3f(0.0);
                o.moving = vec3f(0.0);
                o.truncated = vec3f(0.0);
                o.lit_weight = vec3f(0.0);
                o.state = pcg_hash(p.state ^ 0x27d4eb2fu);
                o.alive = 1u;
                o.lobe = lobe;
                refraction_paths[spare] = o;
                refraction_chain_keep(spare);
            } else {
                p.truncated += p.weight * reflect_weight;
            }
        }
        refraction_chain_disperse(p, s, n, f, 1.0);
        return;
    }
    // A interface lisa segue sempre sem sorteio — também o canal da dispersão já aberto e a dispersão adiada sem a vaga
    // do lobo menor, que antes iam pela roleta (os pontos coloridos que trocavam de um quadro para o outro): o lobo de
    // mais energia segue, o outro vai à vaga livre ou é cortado, e a energia cortada é medida (`truncated`).
    // A interface áspera também, quando há vaga para o lobo menor (spec 050): os pesos dos dois lobos são a média das
    // microfacetas candidatas (`REFRACTION_FACETS`), não o Fresnel de uma só — com a roleta, o reflexo que tocava a água
    // de novo de raspão sumia inteiro numa fração dos pixels (os pontos escuros do mar). Sem vaga, ou com o lobo menor
    // abaixo do corte, ela segue pela roleta, que não perde energia.
    var rough_spare = NONE;
    if (!smooth_node && !disperse && !replaying_exact) {
        let least = p.weight * select(reflect_weight, transmit_weight, luminance(reflect_weight) > luminance(transmit_weight));
        if (max(least.r, max(least.g, least.b)) >= REFRACTION_MINOR_CUT) { rough_spare = refraction_chain_spare(s); }
    }
    let polished = !disperse && (smooth_node || rough_spare != NONE);
    if (polished) {
        let reflects_major = luminance(reflect_weight) > luminance(transmit_weight);
        let major_dir = select(transmit_dir, reflect_dir, reflects_major);
        let major_weight = select(transmit_weight, reflect_weight, reflects_major);
        let minor_dir = select(reflect_dir, transmit_dir, reflects_major);
        let minor_weight = select(reflect_weight, transmit_weight, reflects_major);
        var cut = vec3f(0.0);
        if (any(minor_weight > vec3f(0.0)) && !replaying_exact) {
            // A vaga só é tomada quando há lobo para ela, e só para o lobo que leva luz que se veja: abaixo de
            // `REFRACTION_MINOR_CUT` do pixel, ele é truncado sem gastar a vaga nem as rodadas de um caminho.
            var spare = NONE;
            let minor_energy = p.weight * minor_weight;
            if (!smooth_node) {
                spare = rough_spare;
            } else if (max(minor_energy.r, max(minor_energy.g, minor_energy.b)) >= REFRACTION_MINOR_CUT) {
                spare = refraction_chain_spare(s);
            }
            if (spare != NONE) {
                var o = refraction_chain_continue(p, n, minor_dir, refraction_stack_pick(p.stack, after, reflects_major),
                    minor_weight);
                o.radiance = vec3f(0.0);
                o.moving = vec3f(0.0);
                o.truncated = vec3f(0.0);
                o.lit_weight = vec3f(0.0);
                o.state = pcg_hash(p.state ^ 0x27d4eb2fu);
                o.alive = 1u;
                // O lobo menor é a reflexão quando o maior é a transmissão.
                o.lobe = select(lobe, 0.0, reflects_major);
                refraction_paths[spare] = o;
                refraction_chain_keep(spare);
            } else {
                cut = p.weight * minor_weight;
            }
        }
        // O caminho cujo peso já não leva luz que se veja termina aqui, truncado, em vez de seguir até o teto de
        // interfaces: um só caminho vivo no fim das rodadas faz o estágio despachar o teto inteiro delas no quadro
        // seguinte (medido: o traçado de 0,6 para 12 ms).
        let major_energy = p.weight * major_weight;
        if (max(major_energy.r, max(major_energy.g, major_energy.b)) < REFRACTION_MINOR_CUT) {
            p.truncated += cut + major_energy;
            refraction_paths[s] = refraction_chain_end(p, vec3f(0.0), n.end, vec3f(1.0), false);
            return;
        }
        var c = refraction_chain_split(
            refraction_chain_continue(p, n, major_dir, refraction_stack_pick(p.stack, after, !reflects_major),
                major_weight),
            s, split && !reflects_major, split_red, split_blue);
        if (carry) {
            // A reflexão não separa as cores nem amplia o ângulo.
            let gain = select(refraction_spread_gain(p.dir, major_dir, n.nf), 1.0, reflects_major);
            c = refraction_chain_carry(c, s, gain, select(extra, 0.0, reflects_major), true);
        }
        c.truncated += cut;
        c.lobe = select(0.0, lobe, reflects_major);
        refraction_paths[s] = c;
        refraction_chain_keep(s);
        return;
    }
    let both = any(reflect_weight > vec3f(0.0)) && any(transmit_weight > vec3f(0.0));
    let floor_p = select(1e-4, REFRACTION_ROULETTE_FLOOR, both);
    let p_reflect = clamp(select(p_single, (f.x + f.y + f.z) / 3.0, disperse), floor_p, 1.0 - floor_p);
    let u = refraction_random(&state);
    p.state = state;
    p.flags |= REFRACTION_CHAIN_SAMPLED;
    let reflects = u < p_reflect;
    if (disperse && !reflects && s % REFRACTION_CHAIN_SLOTS == REFRACTION_SLOT_MAIN && refraction_chain_channels_free(s)) {
        refraction_chain_disperse(p, s, n, f, 1.0 - p_reflect);
        return;
    }
    var dir = select(transmit_dir, reflect_dir, reflects);
    var weight = select(transmit_weight, reflect_weight, reflects) / select(1.0 - p_reflect, p_reflect, reflects);
    if (disperse && !reflects) {
        // A vaga da reflexão num meio que dispersa: o índice do verde (limite medido, sem abrir canais).
        let t = refraction_transmit(p.dir, n.m, n.ns, n.nf, n.ior_before.y, n.ior_next.y, n.alpha);
        dir = t.dir;
        weight = vec3f((1.0 - f.y) * t.weight) / (1.0 - p_reflect);
    }
    if (all(weight <= vec3f(0.0))) {
        refraction_paths[s] = refraction_chain_end(p, vec3f(0.0), n.end, vec3f(1.0), false);
        return;
    }
    var c = refraction_chain_split(
        refraction_chain_continue(p, n, dir, refraction_stack_pick(p.stack, after, !reflects), weight),
        s, split && !reflects, split_red, split_blue);
    if (carry) {
        // A reflexão não separa as cores nem amplia o ângulo.
        let gain = select(refraction_spread_gain(p.dir, dir, n.nf), 1.0, reflects);
        c = refraction_chain_carry(c, s, gain, select(extra, 0.0, reflects), false);
    }
    // O ramo refletido leva o lobo da interface; o transmitido não tem a amostragem da fonte no nó (peso do ramo 1).
    c.lobe = select(0.0, lobe, reflects);
    refraction_paths[s] = c;
    refraction_chain_keep(s);
}

/** A palavra do contador de vagas de lobo menor do pixel `i` do bloco (depois das duas listas das vagas vivas). */
fn refraction_chain_pool(i: u32) -> u32 {
    return REFRACTION_CHAIN_HEADER + 2u * refraction_chain_capacity() + i;
}

/**
 * Uma vaga livre do pixel da vaga `s` para um lobo menor, ou `NONE` (spec 042, R6: qualquer caminho do pixel divide,
 * não só o da transmissão): as vagas da 4 em diante saem em ordem de um contador atômico do pixel, que só cresce dentro
 * do bloco — dois caminhos do mesmo pixel na mesma rodada nunca tomam a mesma. Chamar só quando há lobo a seguir: a
 * chamada toma a vaga. O espelho f64 é `takeSlots` (`reference/slots.ts`).
 */
fn refraction_chain_spare(s: u32) -> u32 {
    let i = s / REFRACTION_CHAIN_SLOTS;
    let k = atomicAdd(&refraction_path_queue[refraction_chain_pool(i)], 1u);
    if (k >= REFRACTION_CHAIN_SLOTS - REFRACTION_SLOT_LOBE) { return NONE; }
    return i * REFRACTION_CHAIN_SLOTS + REFRACTION_SLOT_LOBE + k;
}

/** As vagas dos canais da dispersão (2 e 3) do pixel da vaga `s` estão livres. */
fn refraction_chain_channels_free(s: u32) -> bool {
    let first = s - (s % REFRACTION_CHAIN_SLOTS);
    return refraction_paths[first + 2u].pixel == NONE && refraction_paths[first + 3u].pixel == NONE;
}

/**
 * A diferença (rad) entre os ângulos críticos do vermelho e do azul na interface do nó `n` (a reflexão total de cada
 * canal começa num ângulo de incidência próprio); sem ângulo crítico (para o meio mais denso), o maior valor.
 */
fn refraction_chain_critical_gap(n: RefractionNode) -> f32 {
    let red = n.ior_next[0] / max(n.ior_before[0], 1e-6);
    let blue = n.ior_next[2] / max(n.ior_before[2], 1e-6);
    if (red >= 1.0 || blue >= 1.0) { return 3.0e38; }
    return abs(asin(red) - asin(blue));
}

/** Os três canais atravessam a interface dispersiva do nó `n` (nenhum na reflexão total), pela microfaceta dela. */
fn refraction_chain_passes_all(p: RefractionChainState, n: RefractionNode) -> bool {
    for (var k = 0; k < 3; k++) {
        let t = refraction_transmit(p.dir, n.m, n.ns, n.nf, n.ior_before[k], n.ior_next[k], n.alpha);
        if (t.weight <= 0.0) { return false; }
    }
    return true;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_follow_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let n = refraction_chain_live();
    for (var j = gid.x; j < n; j += nwg.x * WORKGROUP_SIZE) { refraction_chain_follow_one(j); }
}

/** A pilha `b` quando `pick_b`, senão `a` (o `select` do WGSL não escolhe structs). */
fn refraction_stack_pick(a: RefractionStack, b: RefractionStack, pick_b: bool) -> RefractionStack {
    if (pick_b) { return b; }
    return a;
}

// ---- O fechamento ----

/**
 * Depois da última rodada de um bloco: por pixel, a vaga que ainda segue conta a energia como truncada; as vagas somadas
 * na ordem delas — a luz, a energia truncada, a parte em movimento, a parte com ruído (a dos caminhos que passaram por
 * um sorteio) —, o fim pela vaga de maior luminância (a primeira no empate), o albedo pela média pesada pela luz (sem
 * luz: o da vaga do fim).
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_resolve_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let base = refraction_chain_base();
    let count = refraction_chain_pixels();
    let size = textureDimensions(refraction_queue_in);
    let block = refraction_chain_block();
    for (var i = gid.x; i < block; i += nwg.x * WORKGROUP_SIZE) {
        var radiance = vec3f(0.0);
        var truncated = 0.0;
        var moving = vec3f(0.0);
        var sampled = 0.0;
        var albedo = vec3f(0.0);
        var light = 0.0;
        var best = -1.0;
        var end = refraction_end(vec3f(0.0), NONE);
        var albedo_best = vec3f(1.0);
        // A largura do cone do pixel no fim de maior luz.
        var width = 0.0;
        var pixel = NONE;
        // Os fins que escapam e os opacos (como ficam guardados) e a luz deles: o registro do pixel
        // (`refraction_ends.wgsl`). Só dos caminhos sem sorteio: a luz dos sorteados é ruído, e sai da reconstrução (a
        // média dos representantes).
        var ends: array<RefractionEnd, REFRACTION_ENDS_SLOTS>;
        var escaped = vec3f(0.0);
        var opaque = vec3f(0.0);
        var fronted = vec3f(0.0);
        var exact = vec3f(0.0);
        for (var k = 0u; k < REFRACTION_CHAIN_SLOTS; k++) {
            // A vaga vazia sai pelo campo dela, sem carregar o registro inteiro (centenas de bytes por vaga).
            if (refraction_paths[REFRACTION_CHAIN_SLOTS * i + k].pixel == NONE) { continue; }
            let p = refraction_paths[REFRACTION_CHAIN_SLOTS * i + k];
            pixel = p.pixel;
            var tr = p.truncated;
            var rad = p.radiance;
            // A vaga ainda viva depois da última rodada: como no limite de interfaces, termina na luz de todas as
            // direções no ponto em que parou (`scene_ambient`), não em preto.
            if (p.alive != 0u) {
                tr += p.weight;
                rad += p.weight * scene_ambient(p.origin);
            }
            radiance += rad;
            truncated += luminance(tr);
            moving += p.moving;
            if ((p.flags & REFRACTION_CHAIN_SAMPLED) != 0u) { sampled += luminance(p.radiance); } else { exact += rad; }
            if (p.alive != 0u) { continue; }
            if ((p.flags & (REFRACTION_CHAIN_ESCAPED | REFRACTION_CHAIN_SAMPLED)) == REFRACTION_CHAIN_ESCAPED) {
                let e = refraction_ends_stored(RefractionEnd(p.origin, p.dir, p.weight, 0.0, NONE, 0u,
                    vec3f(0.0, 1.0, 0.0), 0.0));
                ends[k] = e;
                escaped += e.weight * refraction_escape_light(e.position, e.dir);
            }
            if ((p.flags & (REFRACTION_CHAIN_OPAQUE | REFRACTION_CHAIN_SAMPLED)) == REFRACTION_CHAIN_OPAQUE) {
                // A largura do cone no acerto, como no traçado (`refraction_chain_hit_one`).
                let width = 2.0 * p.spread * max(p.travelled + p.hit_t, 0.0);
                // O trecho da câmera não mostra a fonte (como o desenho): sem o comprimento.
                let reach = select(p.hit_t, 0.0, (p.flags & REFRACTION_CHAIN_CAMERA) != 0u);
                ends[k] = refraction_ends_stored(RefractionEnd(p.hit_position, p.dir, p.weight, width, p.hit_instance,
                    p.hit_primitive, p.hit_normal, reach));
                opaque += p.opaque;
                fronted += ends[k].weight * refraction_end_fronted(ends[k]);
            }
            let l = luminance(p.radiance);
            albedo += l * p.albedo;
            light += l;
            if (l > best) {
                best = l;
                end = p.end;
                albedo_best = p.albedo;
                width = p.spread * (p.travelled + p.hit_t);
            }
        }
        if (pixel == NONE) { continue; }
        let px = vec2u(pixel % size.x, pixel / size.x);
        let a = select(albedo_best, albedo / light, light > 0.0);
        let moved = clamp(luminance(moving) / max(luminance(radiance), 1e-6), 0.0, 1.0);
        // A fração da luz com ruído (sem luz, nenhuma).
        let noisy = clamp(sampled / max(luminance(radiance), 1e-6), 0.0, 1.0);
        // O representante do bloco 2×2 (meia resolução): o resultado vai ao registro do bloco; a reconstrução
        // (`refraction_chain_upsample_main`) o leva aos pixels pedidos.
        let request = textureLoad(refraction_request, px, 0);
        // O registro dos fins do pixel traçado, com a luz dos opacos e a dos caminhos sem sorteio menos a dos fins (a
        // que não se recalcula): a soma das três, com as luzes do traçado, é a parte sem ruído da radiância dele.
        let entry = refraction_ends_entry_given(px, size);
        if (entry != 0u) {
            let at = refraction_ends_at(entry, px, size);
            // Todas as vagas do registro: as que o perfil não usa ficam vazias (peso 0).
            for (var k = 0u; k < REFRACTION_ENDS_SLOTS; k++) { refraction_ends_put(at, k, ends[k]); }
            // O vértice de religação de cada vaga sem sorteio: a luz dele entra na que se recalcula; o das vagas
            // sorteadas e das vazias fica fora (peso 0; a luz dos sorteados é da parte com ruído).
            var nodes = vec3f(0.0);
            for (var k = 0u; k < REFRACTION_CHAIN_SLOTS; k++) {
                var node = RefractionLitNode(vec3f(0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 1.0, 0.0),
                    vec3f(0.0, 1.0, 0.0), 0.0, 0.0, 1.0, 1.0, vec3f(0.0), vec3f(0.0));
                if (refraction_paths[REFRACTION_CHAIN_SLOTS * i + k].pixel == pixel) {
                    let p = refraction_paths[REFRACTION_CHAIN_SLOTS * i + k];
                    if ((p.flags & REFRACTION_CHAIN_SAMPLED) == 0u && any(p.lit_weight > vec3f(0.0))) {
                        node = RefractionLitNode(p.lit_p, oct_unpack(p.lit_nf), oct_unpack(p.lit_ns),
                            oct_unpack(p.lit_v), p.lit_shape.x, p.lit_shape.y, p.lit_shape.z, p.lit_shape.w,
                            p.lit_weight, p.lit_light);
                        nodes += p.lit_light;
                    }
                }
                refraction_ends_node_put(at, k, node);
            }
            refraction_ends_close(at, exact - escaped - opaque - nodes - fronted, opaque + nodes, pixel);
        }
        // Com as luzes mudando a fila traz os quatro pixels do bloco (`refraction_block_traced`): o registro do bloco é
        // só do representante; os outros ficam com o registro dos fins deles, que a reconstrução lê.
        if (!refraction_block_lead(px, size)) { continue; }
        refraction_block_set(refraction_blocks_index(px, size), RefractionBlock(vec4f(radiance, truncated), end,
            vec4f(a, moved), vec4u(time.frame, px.x | (px.y << 16u), request.x, request.y), noisy, width, 0.0));
    }
}

// ---- A reconstrução da meia resolução ----

/**
 * O peso espacial da reconstrução: o bilinear dos blocos (a tenda de raio 2 pixels) pelo centro de cada bloco, não pela
 * posição do representante — os quatro pixels de um bloco ficam com os mesmos pesos (9/16, 3/16, 3/16, 1/16 nos quatro
 * blocos mais próximos) e com a mesma variância. Pela posição do representante (a gaussiana dele), o pixel traçado
 * levava quase só a própria amostra e os outros três a média de quatro: com o ruído do traçado (as cáusticas no fundo
 * sob a água, a luz rebatida), a grade dos traçados saía mais ruidosa — a trama regular de período 2 na água que se
 * move vista pelo vidro, em todo perfil. Os blocos fora da tenda entram com um peso mínimo: o recurso quando os mais
 * próximos mostram outra superfície.
 */
fn refraction_upsample_weight(c: vec2i, q: vec2u) -> f32 {
    let o = abs(vec2f(c) * 2.0 + 0.5 - vec2f(q));
    let tent = max(1.0 - 0.5 * o, vec2f(0.0));
    return tent.x * tent.y + 1e-4 * exp(-dot(o, o) / 8.0);
}

/** O índice do bloco 2×2 do pixel `p` numa tela `size`. */
fn refraction_blocks_index(p: vec2u, size: vec2u) -> u32 {
    let blocks = (size + vec2u(1u)) / 2u;
    let b = p / 2u;
    return b.x + b.y * blocks.x;
}

/**
 * A variação da distância do pedido entre duas amostras dentro do pixel `q` (marcas `flags`, distância `d`): a amostra
 * anda até um pixel em x e em y ao mesmo tempo (o jitter em [-½, ½]² nos dois quadros), então a variação é a soma da
 * maior diferença para os vizinhos pedidos da mesma superfície em cada eixo, não a maior das duas (na diagonal de uma
 * superfície inclinada a distância passava da tolerância e o pixel parado caía na reconstrução).
 */
fn refraction_pixel_depth_step(q: vec2u, size: vec2u, flags: u32, d: f32) -> f32 {
    var axis = vec2f(0.0);
    for (var k = 0u; k < 4u; k++) {
        let o = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1))[k];
        let n = vec2i(q) + o;
        if (any(n < vec2i(0)) || any(n >= vec2i(size))) { continue; }
        let r = textureLoad(refraction_request, vec2u(n), 0);
        if (r.y != flags) { continue; }
        let diff = abs(bitcast<f32>(r.x) - d);
        if (k < 2u) { axis.x = max(axis.x, diff); } else { axis.y = max(axis.y, diff); }
    }
    return axis.x + axis.y;
}

/** A luz que o caminho que escapa por (o, d) encontra: o ambiente e as luzes de área vistas de frente. */
fn refraction_escape_light(o: vec3f, d: vec3f) -> vec3f {
    // Os fins guardados são de caminhos sem sorteio (interfaces lisas: o lobo delta, o peso do ramo inteiro).
    return scene_environment(d) + refraction_sources_seen(o, d, REFRACTION_FAR, 0.0);
}

/**
 * As fontes com tamanho vistas no último trecho do caminho que termina no ponto opaco `e`, na frente dele (o painel com
 * a parede atrás): a parcela do traçado (`refraction_chain_hit_one`) que muda com as luzes, com as de agora.
 */
fn refraction_end_fronted(e: RefractionEnd) -> vec3f {
    if (e.reach <= 0.0) { return vec3f(0.0); }
    return refraction_sources_seen(e.position - e.dir * e.reach, e.dir, e.reach, 0.0);
}

/**
 * A luz dos caminhos sem sorteio do registro em `at` com as luzes de agora: a que fica, a dos fins opacos (recalculada
 * no quadro pelo passe de recálculo), a das fontes vistas na frente deles e a de cada fim que escapa.
 */
fn refraction_ends_light(at: u32) -> vec3f {
    var sum = refraction_ends_rest(at) + refraction_ends_opaque(at);
    for (var k = 0u; k < REFRACTION_CHAIN_SLOTS; k++) {
        let e = refraction_ends_get(at, k);
        if (all(e.weight <= vec3f(0.0))) { continue; }
        if (e.instance != NONE) {
            sum += e.weight * refraction_end_fronted(e);
            continue;
        }
        sum += e.weight * refraction_escape_light(e.position, e.dir);
    }
    return max(sum, vec3f(0.0));
}

// ---- O recálculo dos fins opacos (spec 042, T048/T049) ----
//
// Com as luzes mudando e a câmera parada, o registro de cada pixel que não foi traçado no quadro (o do último traçado
// dele, o do carimbo) recalcula a luz dos fins opacos com as luzes de agora, pelas peças do traçado: os acertos guardados
// na onda (o material avaliado por classe), a luz do ponto opaco (`refraction_chain_light_main`, a mesma do traçado) e a
// soma pelo peso de cada fim no registro. Em blocos de `REFRACTION_CHAIN_PIXELS` registros pelas páginas dadas (duas
// entradas da onda por fim, como as vagas do traçado: cabem na onda do bloco); o bloco corrente no cabeçalho dos fins.
// Sem luz mudando, os kernels saem sem gravar nada (a onda fica vazia).

/** O primeiro registro do bloco corrente do recálculo. */
fn refraction_relight_base() -> u32 {
    return atomicLoad(&refraction_ends[3]) * REFRACTION_CHAIN_PIXELS;
}

/** A primeira palavra do registro `g` das páginas, ou `NONE` fora das páginas dadas. */
fn refraction_relight_at(g: u32, size: vec2u) -> u32 {
    let page = g / REFRACTION_ENDS_RECORDS;
    if (page >= min(atomicLoad(&refraction_ends[1]), refraction_ends_capacity(size))) { return NONE; }
    return REFRACTION_ENDS_HEADER + refraction_ends_tiles(size) + g * REFRACTION_ENDS_WORDS;
}

/** O registro `g` marcado para recalcular neste quadro (`refraction_chain_relight_mark_main`), ou `NONE`. */
fn refraction_relight_marked(g: u32, size: vec2u) -> u32 {
    let at = refraction_relight_at(g, size);
    if (at == NONE || atomicLoad(&refraction_ends[refraction_ends_mark_at(at)]) != time.frame + 1u) { return NONE; }
    return at;
}

/**
 * O registro `g` das páginas a recalcular agora (a primeira palavra dele), ou `NONE`: numa página dada, com pixel, é o
 * registro do ladrilho do pixel na época corrente e o do último traçado dele (o carimbo) — não o traçado agora.
 */
fn refraction_relight_record(g: u32, size: vec2u) -> u32 {
    let page = g / REFRACTION_ENDS_RECORDS;
    if (page >= min(atomicLoad(&refraction_ends[1]), refraction_ends_capacity(size))) { return NONE; }
    let at = REFRACTION_ENDS_HEADER + refraction_ends_tiles(size) + g * REFRACTION_ENDS_WORDS;
    let tag = refraction_ends_tag(at);
    if (tag == 0u || tag == time.frame + 1u) { return NONE; }
    let pixel = refraction_ends_pixel(at);
    if (pixel >= size.x * size.y) { return NONE; }
    let q = vec2u(pixel % size.x, pixel / size.x);
    let entry = refraction_ends_entry(q, size);
    if (entry == 0u || refraction_ends_at(entry, q, size) != at || refraction_stamp_get(pixel).x != tag) { return NONE; }
    return at;
}

/**
 * Os registros do bloco a recalcular neste quadro, marcados (o quadro + 1) — a escolha pelos carimbos das séries fica
 * neste kernel: quem põe na onda e quem soma leem só a marca (cada kernel no que o adaptador concede por estágio).
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_relight_mark_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    if (!refraction_relight_on()) { return; }
    let size = textureDimensions(refraction_request);
    let base = refraction_relight_base();
    for (var i = gid.x; i < REFRACTION_CHAIN_PIXELS; i += nwg.x * WORKGROUP_SIZE) {
        let at = refraction_relight_at(base + i, size);
        if (at == NONE) { continue; }
        let chosen = refraction_relight_record(base + i, size) != NONE;
        atomicStore(&refraction_ends[refraction_ends_mark_at(at)], select(0u, time.frame + 1u, chosen));
    }
}

/** Os fins opacos dos registros do bloco na onda (a entrada par de cada fim; a ímpar e as sem fim opaco vazias). */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_relight_put_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    if (!refraction_relight_on()) { return; }
    ray_volume_begin();
    let size = textureDimensions(refraction_request);
    let base = refraction_relight_base();
    for (var i = gid.x; i < REFRACTION_CHAIN_PIXELS; i += nwg.x * WORKGROUP_SIZE) {
        let at = refraction_relight_marked(base + i, size);
        for (var k = 0u; k < REFRACTION_CHAIN_SLOTS; k++) {
            let j = 2u * (REFRACTION_CHAIN_SLOTS * i + k);
            ray_wave_put_empty(j + 1u, vec4f(0.0));
            if (at == NONE) {
                ray_wave_put_empty(j, vec4f(0.0));
                continue;
            }
            let e = refraction_ends_get(at, k);
            if (e.instance == NONE || all(e.weight <= vec3f(0.0))) {
                ray_wave_put_empty(j, vec4f(0.0));
                continue;
            }
            let hit = RayHit(0.0, e.instance, e.primitive, NONE, vec2f(0.0), 1.0, e.position, e.normal, vec2f(0.0));
            // A direção do raio e a fração do pixel na carga e o estado do sorteio na etiqueta, como no traçado.
            refraction_wave_put(j, hit, time.simulated, e.width,
                vec4f(e.dir, max(e.weight.x, max(e.weight.y, e.weight.z))));
            ray_wave_tag(j, pcg_hash(refraction_seed(refraction_ends_pixel(at), time.frame) ^ (k * 0x9e3779b9u)));
        }
    }
}

/** A luz dos fins opacos de cada registro do bloco, com as luzes de agora, no registro. */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_relight_gather_main(@builtin(global_invocation_id) gid: vec3u,
    @builtin(num_workgroups) nwg: vec3u) {
    if (!refraction_relight_on()) { return; }
    let size = textureDimensions(refraction_request);
    let base = refraction_relight_base();
    for (var i = gid.x; i < REFRACTION_CHAIN_PIXELS; i += nwg.x * WORKGROUP_SIZE) {
        let at = refraction_relight_marked(base + i, size);
        if (at == NONE) { continue; }
        var sum = vec3f(0.0);
        for (var k = 0u; k < REFRACTION_CHAIN_SLOTS; k++) {
            let e = refraction_ends_get(at, k);
            if (e.instance == NONE || all(e.weight <= vec3f(0.0))) { continue; }
            let h = ray_wave_entries[2u * (REFRACTION_CHAIN_SLOTS * i + k)].hit;
            if (h.cls == NONE) { continue; }
            sum += e.weight * h.payload.xyz;
        }
        // Os nós com luz direta, com as luzes de agora (a mesma luz do traçado, `refraction_direct_sources`).
        let seed = refraction_seed(refraction_ends_pixel(at), time.frame);
        for (var m = 0u; m < REFRACTION_ENDS_NODES; m++) {
            let node = refraction_ends_node_get(at, m);
            if (all(node.weight <= vec3f(0.0))) { continue; }
            let direct = refraction_direct_sources(node.p, node.nf, node.ns, node.v, node.alpha, node.ior_before,
                node.ior_next, node.lobe, pcg_hash(seed ^ (m * 0x85ebca6bu)));
            sum += node.weight * direct.xyz;
        }
        refraction_ends_set_opaque(at, sum);
    }
}

/** O bloco seguinte do recálculo. */
@compute @workgroup_size(1)
fn refraction_chain_relight_next_main() {
    atomicAdd(&refraction_ends[3], 1u);
}

/**
 * Quadros em que o valor exato de um pixel vale: a maior volta do representante pelo bloco (`refraction_block_rep`):
 * entre dois traçados do mesmo pixel passam até 6 quadros; em xadrez (Opção B2), até 11. Com a validade menor que a
 * volta, a imagem parada perdia o valor exato nesses quadros e o pixel caía na reconstrução pelos vizinhos (a borda
 * nítida atrás do vidro borrava ~7 % por lado).
 */
const REFRACTION_STAMP_FRAMES: u32 = 6u;

/**
 * A fração da luz por caminhos que tocaram algo que se moveu (o alfa do albedo do bloco) acima da qual o valor exato
 * antigo de um pixel não fica: com a primeira superfície parada (o vidro) e a água atrás dele se movendo, o pixel
 * guardava por até 16 quadros o que o raio viu antes, ao lado do representante de agora — o pontilhado regular de
 * período 2 em toda a água vista pelo vidro.
 */
const REFRACTION_KEEP_MOVING: f32 = 0.01;
/**
 * A margem relativa da luminância do valor exato guardado sobre a faixa dos representantes de agora em volta (os da
 * mesma superfície, 3 × 3 blocos): fora dela o valor guardado é de antes de algo mudar que a marca do movimento não pega
 * (a luz que muda devagar, a água quase parada) e não fica — como o recorte da vizinhança do antisserrilhado temporal.
 * Guardados por até 7 quadros enquanto o representante do bloco era traçado de novo, os quatro pixels de cada bloco
 * mostravam quadros diferentes, e a diferença saía na grade dos blocos: a trama regular de período 2 sobre o vidro e o
 * que se vê por ele, com a cena parada.
 */
const REFRACTION_KEEP_RANGE: f32 = 0.02;
/**
 * A fração da luz com ruído (o ruído do bloco: a luz de amostras sorteadas) acima da qual a faixa não vale: ali a amostra
 * exata de um quadro cai fora da faixa dos vizinhos pelo próprio ruído, e é o acúmulo dos valores exatos que dá a
 * imagem (o vidro fosco, o prisma, as luzes sorteadas).
 */
const REFRACTION_KEEP_NOISY: f32 = 0.05;
/** A variação relativa dos representantes em volta até a qual a vizinhança é lisa (a faixa vale). */
const REFRACTION_KEEP_FLAT: f32 = 0.1;
const REFRACTION_STAMP_FRAMES_CHECKER: u32 = 11u;

/** Passos do deslocamento da amostra dentro do pixel na etiqueta do último traçado (5 bits por eixo). */
const REFRACTION_TRACE_STEPS: f32 = 31.0;

/**
 * A etiqueta do último traçado (`REFRACTION_TRACE_FORMAT`): o registro `record`, o deslocamento `jitter` (pixels) e se
 * o ponto dele discordava dos traçados anteriores em volta (`off`, bit 30: `refraction_chain_change_main`).
 */
fn refraction_trace_tag(record: u32, jitter: vec2f, off: bool) -> u32 {
    let k = vec2u(round(clamp(jitter + 0.5, vec2f(0.0), vec2f(1.0)) * REFRACTION_TRACE_STEPS));
    return min(record, 0xFFFFFu) | (k.x << 20u) | (k.y << 25u) | select(0u, 0x40000000u, off) | 0x80000000u;
}

/** O deslocamento da amostra (pixels) na etiqueta `tag` do último traçado. */
fn refraction_trace_jitter(tag: u32) -> vec2f {
    return vec2f(f32((tag >> 20u) & 31u), f32((tag >> 25u) & 31u)) / REFRACTION_TRACE_STEPS - 0.5;
}

/**
 * Com a cena parada, o ponto mostrado por duas amostras a `g` pixels uma da outra na tela fica a até a largura por
 * pixel no ponto vezes `g`; a folga sobre isso cobre a curvatura da imagem que a superfície leva entre elas. Empírico:
 * a 2 a água das partículas parada (a física em pausa) vista pelo vidro perdia o valor exato em muitos blocos; a 4 a
 * que se move guardava mais o de antes.
 */
const REFRACTION_KEEP_DRIFT: f32 = 3.0;

/**
 * O que o bloco do representante `rep` mostra mudou desde os últimos traçados em volta — o gradiente temporal da
 * reconstrução (como o do A-SVGF, Schied et al. 2018: a amostra de agora contra a anterior na mesma posição)? Entre os
 * últimos traçados dos pixels 3 × 3 em volta dele (`refraction_trace_previous`, da mesma superfície do pedido `request`
 * e do mesmo objeto do ponto de agora `end`), o de amostra mais perto na tela da de agora (o pixel mais o deslocamento
 * dentro dele): o ponto dele a mais de `REFRACTION_KEEP_DRIFT` × `scale` (a largura por pixel no ponto) × a distância
 * entre as amostras do ponto de agora é a mudança, confirmada pela segunda mais perto (quando há): uma só discorda onde
 * a imagem que a superfície leva se curva mais que a folga entre as amostras (a borda de uma lente). A água das
 * partículas nunca é marcada em movimento (`ray_volume_hit`) e o que se vê por ela muda sem a marca: sem este gradiente
 * os pixels do bloco guardavam o valor exato de quadros diferentes — o granulado de pixel a pixel em toda a água que se
 * move vista pelo vidro. Pela amostra mais perto, e não pelo traçado anterior do próprio pixel, o deslocamento da
 * amostra pelo antisserrilhado temporal não conta como mudança onde a superfície amplia a imagem (as gotas, a água
 * ondulada parada). Sem traçado do mesmo objeto em volta, não se sabe: não mudou.
 */
fn refraction_block_changed(rep: vec2u, size: vec2u, end: vec4f, request: vec2u, scale: f32) -> bool {
    let now = vec2f(rep) + 0.5 + cameras[active_camera.slot].jitter.zw;
    let id = min(bitcast<u32>(end.w), 0xFFFFFu);
    let d = bitcast<f32>(request.x);
    // As duas amostras mais perto: (a distância na tela, se o ponto dela discorda do de agora).
    var first = vec2f(3.0e38, 0.0);
    var second = vec2f(3.0e38, 0.0);
    for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
            let p = vec2i(rep) + vec2i(dx, dy);
            if (any(p < vec2i(0)) || any(p >= vec2i(size))) { continue; }
            let r = textureLoad(refraction_request, vec2u(p), 0);
            if (r.y != request.y || abs(bitcast<f32>(r.x) - d) > 0.02 * d + 1e-3) { continue; }
            let t = textureLoad(refraction_trace_previous, vec2u(p), 0);
            if ((t.w & 0x80000000u) == 0u || (t.w & 0xFFFFFu) != id) { continue; }
            let gap = distance(vec2f(p) + 0.5 + refraction_trace_jitter(t.w), now);
            let off = distance(bitcast<vec3f>(t.xyz), end.xyz)
                > REFRACTION_KEEP_DRIFT * scale * max(gap, 1.0 / REFRACTION_TRACE_STEPS);
            let c = vec2f(gap, select(0.0, 1.0, off));
            if (gap < first.x) {
                second = first;
                first = c;
            } else if (gap < second.x) {
                second = c;
            }
        }
    }
    if (first.x >= 3.0e38) { return false; }
    return first.y > 0.5 && (second.x >= 3.0e38 || second.y > 0.5);
}

/**
 * A mudança de cada bloco traçado neste quadro (`RefractionBlock.change`: 0 não, 1 o ponto discorda só agora, 2 mudou),
 * depois do fechamento de todos e antes da reconstrução, com a câmera parada (com ela em movimento nenhum valor antigo
 * fica e o xadrez não reconstrói pela cena de antes): `refraction_block_changed` com a largura por pixel no ponto do
 * representante — o cone do pixel ali ou, maior, a distância por pixel aos pontos dos representantes traçados agora nos
 * blocos em volta (o que a superfície amplia), da mesma superfície e do mesmo objeto. A mudança pede a discordância
 * também num traçado anterior do bloco (o bit 30 da etiqueta dos pixels dele): a água que se move discorda em todos os
 * quadros; a parada, só onde a curva da imagem entre duas amostras passa da folga — num quadro, pelo deslocamento
 * delas, e raramente no seguinte.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_change_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let size = textureDimensions(refraction_request);
    let blocks = vec2i((size + vec2u(1u)) / 2u);
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= u32(blocks.x * blocks.y)) { return; }
    let block = refraction_block_get(i);
    if (block.tag.x != time.frame || !refraction_camera_still()) { return; }
    let rep = vec2u(block.tag.y & 0xFFFFu, block.tag.y >> 16u);
    let d = bitcast<f32>(block.tag.z);
    let id = bitcast<u32>(block.end.w);
    let c = vec2i(i32(i) % blocks.x, i32(i) / blocks.x);
    var scale = block.width;
    for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
            let n = c + vec2i(dx, dy);
            if ((dx == 0 && dy == 0) || any(n < vec2i(0)) || any(n >= blocks)) { continue; }
            let other = refraction_block_get(u32(n.x + n.y * blocks.x));
            if (other.tag.x != time.frame || other.tag.w != block.tag.w
                || abs(bitcast<f32>(other.tag.z) - d) > 0.02 * d + 1e-3 || bitcast<u32>(other.end.w) != id) {
                continue;
            }
            let r = vec2f(f32(other.tag.y & 0xFFFFu), f32(other.tag.y >> 16u));
            scale = max(scale, distance(other.end.xyz, block.end.xyz) / max(distance(r, vec2f(rep)), 1.0));
        }
    }
    if (!refraction_block_changed(rep, size, block.end, block.tag.zw, scale)) { return; }
    var before = false;
    let corner = rep & vec2u(~1u);
    for (var k = 0u; k < 4u; k++) {
        let p = corner + vec2u(k & 1u, k >> 1u);
        if (any(p >= size)) { continue; }
        before = before || (textureLoad(refraction_trace_previous, p, 0).w & 0xC0000000u) == 0xC0000000u;
    }
    refraction_blocks[i].change = select(1.0, 2.0, before);
}

/**
 * Cada pixel pedido pelos representantes traçados neste quadro nos blocos em volta (3 × 3 blocos): o próprio, quando foi
 * o representante (o valor exato, com o carimbo: o quadro e a distância do pedido, `refraction_stamps`); senão, com a
 * câmera parada e a mesma superfície de quando foi traçado (a mesma distância do pedido, carimbo da volta corrente), o
 * valor exato dele fica — a imagem parada é a de resolução cheia; senão (a superfície mudou: a câmera ou a água se moveram) a média com o
 * peso da distância em pixels, só dos que mostram a mesma superfície do pedido (as marcas e a distância dele, como no
 * bloco), com o fim (o guia) do mais próximo. Sem nenhum, o pixel fica com o valor anterior. O filtro temporal sabe
 * quais são reconstruídos (`temporal_filter_source_fresh`): neles guarda o histórico válido. Onde o que o bloco mostra
 * mudou (`RefractionBlock.change`, a água que se move vista pelo vidro), nem o valor exato antigo fica nem, em xadrez,
 * entram os blocos do quadro anterior. O traçado de agora vai ao último traçado do pixel (`refraction_trace_out`).
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_chain_upsample_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let size = textureDimensions(refraction_request);
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= size.x * size.y) { return; }
    let q = vec2u(i % size.x, i / size.x);
    // O último traçado é uma série temporal (spec 037): o pixel não traçado agora leva o anterior à fatia de agora.
    textureStore(refraction_trace_out, q, textureLoad(refraction_trace_previous, q, 0));
    // O sinal também (spec 042, T047): o pixel que guarda o valor exato fica com o do quadro anterior.
    textureStore(refraction_radiance_out, q, textureLoad(refraction_radiance_previous, q, 0));
    textureStore(refraction_albedo_out, q, textureLoad(refraction_albedo_previous, q, 0));
    textureStore(refraction_noise_out, q, textureLoad(refraction_noise_previous, q, 0));
    let own = textureLoad(refraction_request, q, 0);
    if ((own.y & REFRACTION_REQUEST_VALID) == 0u) { return; }
    let d = bitcast<f32>(own.x);
    let stamp = refraction_stamp_get(i);
    let blocks = vec2i((size + vec2u(1u)) / 2u);
    let center = vec2i(q / 2u);
    var sum = vec4f(0.0);
    var albedo = vec4f(0.0);
    var noise = 0.0;
    var weight = 0.0;
    // A luz dos caminhos com sorteio (a fração com ruído de cada representante), na mesma média.
    var sampled = vec3f(0.0);
    var end = vec4f(0.0);
    var nearest = 1e9;
    // O representante mais próximo com as mesmas marcas, em qualquer distância: o recurso quando nenhum mostra a mesma
    // superfície (a borda de um objeto que se move) — melhor que o valor de quadros atrás.
    var near_any = 1e9;
    var fallback: RefractionBlock;
    // O que o bloco do pixel mostra mudou desde os últimos traçados ali (`refraction_chain_change_main`: a água das
    // partículas, sem a marca de movimento)? Pelo próprio bloco quando traçado agora; em xadrez, o bloco do quadro
    // anterior pelos dos lados, traçados agora. Então os blocos do quadro anterior ficam de fora — mostram a cena de
    // antes —, e o valor exato antigo também não fica.
    var changed = false;
    for (var k = 0u; k < 5u; k++) {
        let c = center + array<vec2i, 5>(vec2i(0, 0), vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1))[k];
        if (any(c < vec2i(0)) || any(c >= blocks)) { continue; }
        let b = u32(c.x + c.y * blocks.x);
        let neighbour = refraction_block_get(b);
        let tag = neighbour.tag;
        if (tag.x != time.frame || tag.w != own.y || abs(bitcast<f32>(tag.z) - d) > 0.02 * d + 1e-3) { continue; }
        changed = changed || neighbour.change > 1.5;
        // O próprio bloco traçado agora basta.
        if (k == 0u) { break; }
    }
    // A luz da mesma superfície em volta veio por algo que se moveu (a água atrás do vidro, a película nele)? Então o
    // que o pixel mostra mudou mesmo com a primeira superfície parada: o valor exato antigo não fica.
    // Com as luzes mudando, o valor exato de quadros atrás traz a luz de antes: fica só o pixel com os fins de caminho
    // guardados (a página do ladrilho dele, `refraction_ends.wgsl`), que recalcula a luz deles com as de agora — e com a
    // câmera parada, a condição do valor que fica; senão, como onde algo se moveu.
    let lit = refraction_lights_changed();
    let entry = refraction_ends_entry(q, size);
    let still = refraction_camera_still();
    var moving = changed || (lit && (entry == 0u || !still));
    // A faixa da luminância dos representantes de agora da mesma superfície (`REFRACTION_KEEP_RANGE`).
    var low = 3.0e38;
    var high = 0.0;
    var noisy = 0.0;
    // O pixel é o representante traçado agora (o valor exato dele).
    var own_traced = false;
    var own_block: RefractionBlock;
    for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
            let c = center + vec2i(dx, dy);
            if (any(c < vec2i(0)) || any(c >= blocks)) { continue; }
            let block = refraction_block_get(u32(c.x + c.y * blocks.x));
            let tag = block.tag;
            // Em xadrez (Opção B2) a vizinhança tem os blocos deste quadro e os do anterior (a outra metade).
            let fresh = tag.x == time.frame
                || (refraction.checkerboard != 0u && tag.x + 1u == time.frame && !changed);
            if (!fresh || tag.w != own.y) { continue; }
            let r = vec2u(tag.y & 0xFFFFu, tag.y >> 16u);
            let to_rep = dot(vec2f(r) - vec2f(q), vec2f(r) - vec2f(q));
            if (to_rep < near_any) {
                near_any = to_rep;
                fallback = block;
            }
            let dr = bitcast<f32>(tag.z);
            if (abs(dr - d) > 0.02 * d + 1e-3) { continue; }
            let radiance = block.radiance;
            let hit = block.end;
            let alb = block.albedo;
            moving = moving || alb.a > REFRACTION_KEEP_MOVING;
            let lum = luminance(radiance.rgb);
            low = min(low, lum);
            high = max(high, lum);
            noisy = max(noisy, block.noise);
            if (all(r == q)) {
                own_block = block;
                own_traced = true;
            }
            let dist2 = dot(vec2f(r) - vec2f(q), vec2f(r) - vec2f(q));
            let w = refraction_upsample_weight(c, q);
            sum += w * radiance;
            sampled += w * block.noise * radiance.rgb;
            albedo += w * alb;
            noise += w * block.noise;
            weight += w;
            if (dist2 < nearest) {
                nearest = dist2;
                end = hit;
            }
        }
    }
    // O traçado de agora do pixel (em xadrez, o bloco pode ser do quadro anterior: o traçado já foi guardado).
    if (own_traced && own_block.tag.x == time.frame) {
        textureStore(refraction_trace_out, q, vec4u(bitcast<vec3u>(own_block.end.xyz),
            refraction_trace_tag(bitcast<u32>(own_block.end.w), cameras[active_camera.slot].jitter.zw,
                own_block.change > 0.5)));
    }
    // O representante fica com o valor exato dele quando nada em volta se moveu. Com movimento, os 3 pixels do bloco que
    // não foram traçados saem da reconstrução e o traçado sairia nítido entre eles: um pixel diferente a cada 2 × 2, o
    // pontilhado regular onde a imagem tem detalhe mais fino que o bloco (as gotas, a água que ondula). Então ele também
    // sai da reconstrução, com o peso 1 da própria amostra — a imagem em movimento fica com a resolução do bloco, sem
    // padrão; parada, a volta do representante e o antisserrilhado temporal a levam à resolução cheia.
    if (own_traced && !moving) {
        // Com as luzes mudando, como nos quadros em que o pixel não é traçado: os caminhos sem sorteio do registro
        // (o deste traçado) e a luz dos sorteados pela média em volta — senão o pixel traçado mostrava a amostra dele.
        var shown = own_block.radiance;
        if (lit) {
            shown = vec4f(refraction_ends_light(refraction_ends_at(entry, q, size)) + sampled / weight, shown.a);
        }
        textureStore(refraction_radiance_out, q, shown);
        textureStore(refraction_hit_out, q, own_block.end);
        // Com as luzes mudando, a marca de movimento cheia: o filtro do sinal traçado (`refraction_change`) encurta o
        // histórico do pixel — senão acumulava a luz de quadros diferentes.
        textureStore(refraction_albedo_out, q, vec4f(own_block.albedo.rgb, select(own_block.albedo.a, 1.0, lit)));
        textureStore(refraction_noise_out, q, vec4f(own_block.noise));
        // O carimbo: o quadro, a distância do pedido, a luminância e a energia truncada do valor exato.
        refraction_stamp_set(i, vec4u(time.frame + 1u, own.x, bitcast<u32>(luminance(shown.rgb)),
            bitcast<u32>(shown.a)));
        return;
    }
    // A mesma superfície de quando foi traçado (na volta corrente, a distância do pedido não mudou): o valor exato fica.
    // Com o antisserrilhado temporal a amostra se desloca dentro do pixel a cada quadro: a tolerância é a variação da
    // distância em um pixel (a câmera que se move anda vários por quadro); sem ele, qualquer mudança é movimento (a água
    // que ondula muda a distância sem andar um pixel).
    let ds = bitcast<f32>(stamp.y);
    let jittered = any(cameras[active_camera.slot].jitter.zw != vec2f(0.0));
    let tolerance = select(0.0, refraction_pixel_depth_step(q, size, own.y, d), jittered) + 1e-4 * d;
    // Em xadrez (Opção B2) a volta do representante pelo bloco é mais longa (a vez e a fase giram por ciclo).
    let stamp_frames = select(REFRACTION_STAMP_FRAMES, REFRACTION_STAMP_FRAMES_CHECKER, refraction.checkerboard != 0u);
    // O ponto mostrado é uma série temporal (spec 037): o pixel que guarda o valor leva o do quadro anterior à fatia de
    // agora.
    let kept = textureLoad(refraction_hit_previous, q, 0);
    // Com a câmera em movimento, nenhum valor fica: a tolerância da distância é a variação dela entre vizinhos, e vendo o
    // vidro ou a água quase de lado ela é grande — a câmera girava e 3 de cada 4 pixels mostravam por até 4 quadros a
    // imagem refratada antiga (a refração com retardo).
    let kept_lum = bitcast<f32>(stamp.z);
    let margin = REFRACTION_KEEP_RANGE * high;
    // A faixa só onde a vizinhança é lisa (a trama aparecia no plano liso; na borda e no detalhe o valor exato fora da
    // faixa dos representantes é a resolução cheia).
    let flat = high - low <= REFRACTION_KEEP_FLAT * high;
    let in_range = (kept_lum >= low - margin && kept_lum <= high + margin) || noisy > REFRACTION_KEEP_NOISY || !flat;
    // Com as luzes mudando, o registro dos fins do traçado guardado (o do carimbo): sem ele, a reconstrução.
    var at = 0u;
    if (lit && entry != 0u) { at = refraction_ends_at(entry, q, size); }
    let relit = lit && entry != 0u && refraction_ends_tag(at) == stamp.x;
    // O pixel traçado agora sem ser o representante do bloco (com as luzes mudando a fila traz os quatro): os caminhos
    // sem sorteio do registro dele, deste quadro, e a luz dos sorteados pela média em volta, como no representante.
    if (lit && entry != 0u && still && !moving && weight > 0.0 && refraction_ends_tag(at) == time.frame + 1u) {
        let radiance = refraction_ends_light(at) + sampled / weight;
        // O ponto mostrado: o do último traçado guardado do pixel; sem ele, o do representante mais próximo.
        textureStore(refraction_hit_out, q, select(end, kept, stamp.x != 0u));
        textureStore(refraction_radiance_out, q, vec4f(radiance, sum.a / weight));
        refraction_stamp_set(i, vec4u(time.frame + 1u, own.x, bitcast<u32>(luminance(radiance)),
            bitcast<u32>(sum.a / weight)));
        return;
    }
    if (still && !moving && in_range && stamp.x != 0u && time.frame + 1u - stamp.x < stamp_frames
        && abs(ds - d) <= tolerance && (!lit || (relit && weight > 0.0))) {
        textureStore(refraction_hit_out, q, kept);
        if (relit) {
            // O caminho do último traçado do pixel com as luzes de agora.
            let radiance = refraction_ends_light(at) + sampled / weight;
            textureStore(refraction_radiance_out, q, vec4f(radiance, bitcast<f32>(stamp.w)));
            refraction_stamp_set(i, vec4u(stamp.x, stamp.y, bitcast<u32>(luminance(radiance)), stamp.w));
        }
        return;
    }
    refraction_stamp_set(i, vec4u(0u));
    if (weight <= 0.0) {
        textureStore(refraction_hit_out, q, kept);
        if (near_any < 1e9) {
            textureStore(refraction_radiance_out, q, fallback.radiance);
            textureStore(refraction_hit_out, q, fallback.end);
            textureStore(refraction_albedo_out, q, fallback.albedo);
            textureStore(refraction_noise_out, q, vec4f(fallback.noise));
        }
        return;
    }
    textureStore(refraction_radiance_out, q, sum / weight);
    textureStore(refraction_hit_out, q, end);
    // A marca de movimento do pixel é só a de quem se moveu. Com as luzes mudando, o filtro do sinal traçado encurta o
    // histórico pelo quanto a luz do pixel mudou de fato (o gradiente temporal, `refraction_change`): a marca cheia em
    // todo pixel recomeçava o filtro a cada quadro, e a parte sorteada da luz (os ramos escolhidos, a dispersão) chegava
    // sem filtro — as gemas sob luzes girando saíam com pontos soltos e mais escuras que paradas.
    textureStore(refraction_albedo_out, q, albedo / weight);
    textureStore(refraction_noise_out, q, vec4f(noise / weight));
}
