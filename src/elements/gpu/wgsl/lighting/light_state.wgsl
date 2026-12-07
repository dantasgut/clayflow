// O estado das fontes (spec 042, R10; constituição VII): um grupo por quadro, antes de quem ilumina. Compara cada luz
// do pool com o retrato dela guardado na série (`light_state_previous`, a fatia do quadro anterior do canal temporal da
// spec 037) por duas folgas — a fina (o que muda a imagem: 0,5 %, 0,02°, 1 mm) e a larga (o que pede resposta de quem
// acumula devagar: 3 %, 1°, 1 cm) — e grava a fatia do quadro (`light_state_out`): o quadro, a contagem, a lista
// compacta das fontes visíveis a raios e, por luz, os dois retratos com o quadro da última mudança de cada um. O
// retrato só troca na mudança: a luz que anda devagar, abaixo da folga a cada quadro, muda quando se afasta do
// guardado. O primeiro retrato (a cena que começa, a série refeita) não é mudança. É o único detector de mudança das
// luzes e a única contagem delas: todo sistema com histórico lê `light_state` (`light_state_read.wgsl`).
// Produz também a luz do quadro (spec 044): o pool `lights` (`LightFrame`) é o dado da aplicação (`light_sources`) com
// a posição no referencial da câmera ativa, pela diferença exata de blocos — o que quem ilumina lê. Os retratos guardam
// a posição absoluta (aproximada em f32 longe da origem: a mesma luz parada dá o mesmo valor, e não há mudança).
// O referencial do quadro vem de `light_state_reference` (a câmera ativa, ou a origem numa cena sem câmera).
// Requer: WORKGROUP_SIZE, PI, lights (escrita), light_sources, light_state_reference, position_block, LIGHT_LIMIT,
// light_source, light_state_params, light_state_out, light_state_previous, LIGHT_STATE_HEADER, LIGHT_STATE_VISIBLE,
// LIGHT_STATE_WORDS.

/** Palavras de um retrato: os campos da luz (4 escalares e 6 vetores) e, na última livre, o quadro da mudança + 1. */
const LIGHT_STATE_SNAPSHOT: u32 = 32u;

var<workgroup> light_state_fine: atomic<u32>;
var<workgroup> light_state_coarse: atomic<u32>;

fn light_state_at(i: u32) -> u32 {
    return LIGHT_STATE_HEADER + LIGHT_STATE_VISIBLE + i * LIGHT_STATE_WORDS;
}

fn light_state_vec(at: u32) -> vec4f {
    return bitcast<vec4f>(vec4u(light_state_previous[at], light_state_previous[at + 1u], light_state_previous[at + 2u],
        light_state_previous[at + 3u]));
}

/** `a` e `b` diferem mais de `rel` (relativo ao maior). */
fn light_state_rel(a: f32, b: f32, rel: f32) -> bool {
    return abs(a - b) > rel * max(max(abs(a), abs(b)), 1e-9);
}

fn light_state_rel3(a: vec3f, b: vec3f, rel: f32) -> bool {
    return light_state_rel(a.x, b.x, rel) || light_state_rel(a.y, b.y, rel) || light_state_rel(a.z, b.z, rel);
}

/** As direções `a` e `b` se afastam mais que o ângulo de cosseno `cos_max` (uma delas nula: não). */
fn light_state_turned(a: vec3f, b: vec3f, cos_max: f32) -> bool {
    let la = length(a);
    let lb = length(b);
    return la > 0.0 && lb > 0.0 && dot(a, b) / (la * lb) < cos_max;
}

/**
 * A luz `l` longe do retrato em `at`: o tipo, a sombra, a forma ou a marca de visível; a intensidade, a cor, o alcance,
 * os cones ou as medidas da fonte mais de `rel`; a direção ou o eixo mais que o ângulo de cosseno `cos_max`; a posição
 * mais de `reach`. O canal da sombra de área nas marcas não é mudança da luz.
 */
fn light_state_moved(l: Light, at: u32, rel: f32, cos_max: f32, reach: f32) -> bool {
    if (light_state_previous[at] != l.kind || light_state_previous[at + 1u] != l.castShadow) { return true; }
    if (light_state_rel(bitcast<f32>(light_state_previous[at + 2u]), l.intensity, rel)
        || light_state_rel(bitcast<f32>(light_state_previous[at + 3u]), l.range, rel)) { return true; }
    if (distance(light_state_vec(at + 4u).xyz, l.position.xyz) > reach) { return true; }
    if (light_state_turned(light_state_vec(at + 8u).xyz, l.direction.xyz, cos_max)) { return true; }
    if (light_state_rel3(light_state_vec(at + 12u).xyz, l.color.xyz, rel)) { return true; }
    let cones = light_state_vec(at + 16u);
    if (light_state_rel(cones.x, l.cones.x, rel) || light_state_rel(cones.y, l.cones.y, rel)) { return true; }
    if (light_state_turned(light_state_vec(at + 20u).xyz, l.axis.xyz, cos_max)) { return true; }
    let source = light_state_vec(at + 24u);
    return light_state_rel(source.x, l.source.x, rel) || light_state_rel(source.y, l.source.y, rel)
        || source.z != l.source.z || (u32(source.w) & 1u) != (u32(l.source.w) & 1u);
}

fn light_state_put(at: u32, v: vec4f) {
    let u = bitcast<vec4u>(v);
    light_state_out[at] = u.x;
    light_state_out[at + 1u] = u.y;
    light_state_out[at + 2u] = u.z;
    light_state_out[at + 3u] = u.w;
}

/** O retrato da luz `l` em `at`, com o quadro da mudança `stamp` (+ 1; 0: nenhuma). */
fn light_state_store(at: u32, l: Light, stamp: u32) {
    light_state_out[at] = l.kind;
    light_state_out[at + 1u] = l.castShadow;
    light_state_out[at + 2u] = bitcast<u32>(l.intensity);
    light_state_out[at + 3u] = bitcast<u32>(l.range);
    light_state_put(at + 4u, l.position);
    light_state_put(at + 8u, l.direction);
    light_state_put(at + 12u, l.color);
    light_state_put(at + 16u, l.cones);
    light_state_put(at + 20u, l.axis);
    light_state_put(at + 24u, l.source);
    light_state_out[at + 28u] = stamp;
}

/** O retrato de `at` (com o quadro da mudança dele) segue como estava. */
fn light_state_keep(at: u32) {
    for (var w = 0u; w < LIGHT_STATE_SNAPSHOT; w++) { light_state_out[at + w] = light_state_previous[at + w]; }
}

/** A luz `s` da aplicação como `Light`, com a posição `position`. */
fn light_state_light(s: LightSource, position: vec3f) -> Light {
    return Light(s.kind, s.castShadow, s.intensity, s.range, vec4f(position, s.position.w), s.direction, s.color,
        s.cones, s.axis, s.source);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn light_state_main(@builtin(local_invocation_index) lid: u32) {
    // Todos os slots do pool (os livres ficam zerados, `clearOnRelease`: iguais ao retrato, sem área): a contagem não
    // passa pela CPU.
    let count = min(arrayLength(&light_sources), LIGHT_LIMIT);
    let reference = light_state_reference();
    let valid = light_state_previous[2] == 1u;
    let before = light_state_previous[1];
    let frame = light_state_previous[0] + 1u;
    // O primeiro retrato não é mudança; outra contagem de luzes é.
    let resized = valid && before != count;
    if (lid == 0u) {
        atomicStore(&light_state_fine, select(0u, 1u, resized));
        atomicStore(&light_state_coarse, select(0u, 1u, resized));
    }
    workgroupBarrier();
    for (var i = lid; i < count; i += WORKGROUP_SIZE) {
        let s = light_sources[i];
        // A luz do quadro: a posição no referencial da câmera ativa.
        lights[i] = light_state_light(s, relative_point(s.block.xyz, s.position.xyz, reference.block, reference.origin));
        // Os retratos pela posição absoluta.
        let l = light_state_light(s, block_absolute(s.block.xyz, s.position.xyz));
        let at = light_state_at(i);
        // A luz que não tinha retrato (a cena que começa, a luz que entrou) ganha os dois.
        let fresh = !valid || i >= before;
        let fine = fresh || light_state_moved(l, at, 0.005, cos(0.02 * PI / 180.0), 1e-3);
        let coarse = fresh || light_state_moved(l, at + LIGHT_STATE_SNAPSHOT, 0.03, cos(PI / 180.0), 1e-2);
        let stamp = select(frame + 1u, 0u, !valid);
        if (fine) { light_state_store(at, l, stamp); } else { light_state_keep(at); }
        if (coarse) {
            light_state_store(at + LIGHT_STATE_SNAPSHOT, l, stamp);
        } else {
            light_state_keep(at + LIGHT_STATE_SNAPSHOT);
        }
        if (valid && fine) { atomicStore(&light_state_fine, 1u); }
        if (valid && coarse) { atomicStore(&light_state_coarse, 1u); }
    }
    workgroupBarrier();
    if (lid != 0u) { return; }
    light_state_out[0] = frame;
    light_state_out[1] = count;
    light_state_out[2] = 1u;
    light_state_out[4] = select(light_state_previous[4], frame + 1u, atomicLoad(&light_state_fine) != 0u);
    light_state_out[5] = select(light_state_previous[5], frame + 1u, atomicLoad(&light_state_coarse) != 0u);
    // A lista compacta das fontes visíveis a raios (as com área e a marca), na ordem do pool; as que não cabem ficam
    // contadas em [6].
    var seen = 0u;
    var visible = 0u;
    for (var i = 0u; i < LIGHT_LIMIT; i++) {
        if (i >= count) { break; }
        let s = light_sources[i];
        let l = light_state_light(s, s.position.xyz);
        if (l.intensity <= 0.0 || light_source_shape(l) == LIGHT_SHAPE_NONE || !light_source_visible(l)) { continue; }
        if (visible < min(light_state_params.visible, LIGHT_STATE_VISIBLE)) {
            light_state_out[LIGHT_STATE_HEADER + visible] = i;
            visible++;
        }
        seen++;
    }
    light_state_out[3] = visible;
    light_state_out[6] = seen - visible;
    light_state_out[7] = 0u;
}
