// O depósito das partículas na grade de um `FogVolume` (spec 047, T049, R9): cada partícula viva de um sistema soma, nos
// oito nós da grade em volta dela (pesos trilineares), o peso dela e — conforme as grandezas pedidas — o peso vezes a
// temperatura e vezes a cor, em ponto fixo por soma atômica (o resultado não depende da ordem das partículas). A grade
// é a da caixa que contém o volume (os nós nas faces dela); a partícula fora da caixa não deposita. O passe
// `particle_deposit_resolve.wgsl` converte as somas na grade do volume e as zera.
// Requer: particles, pd_body, pd_life, pd_sums, position_block, fixed_point, PARTICLE_ALIVE, o módulo do desenho do
// layout dos atributos do sistema (a cor e a temperatura de cada partícula).

/** Palavras de `pd_body` (escritas pela CPU quando o depósito, o sistema ou o volume mudam). */
const PD_FIRST: u32 = 0u;
const PD_STRIDE: u32 = 1u;
const PD_POS: u32 = 2u;
/** O deslocamento do bloco da posição (spec 044), `NONE` sem ele. */
const PD_BLOCK: u32 = 3u;
/** O primeiro slot do sistema no pool da vida (4 palavras por partícula), `NONE` sem ela. */
const PD_LIFE: u32 = 4u;
/** O deslocamento da cor no registro da partícula, `NONE` sem ela. */
const PD_COLOR: u32 = 5u;
/** As grandezas depositadas além da densidade: bit 0 a temperatura, bit 1 a cor. */
const PD_FIELDS: u32 = 6u;
/** Palavras por célula da grade do volume (1 ou 5). */
const PD_WORDS: u32 = 7u;
/** Os nós da grade por eixo (3 palavras) e as partículas do sistema. */
const PD_SIZE: u32 = 8u;
const PD_COUNT: u32 = 11u;
/** O centro do volume: o bloco (3 palavras, `i32`) e a parte local (3 `f32`); depois a quantidade por partícula. */
const PD_CENTER_BLOCK: u32 = 12u;
const PD_CENTER: u32 = 16u;
const PD_AMOUNT: u32 = 19u;
/** As meias-medidas da caixa (3 `f32`) e a temperatura das partículas sem o atributo (K). */
const PD_EXTENT: u32 = 20u;
const PD_KELVIN: u32 = 23u;

const PD_FIELD_TEMPERATURE: u32 = 1u;
const PD_FIELD_COLOR: u32 = 2u;
/** Somas por nó: o peso, o peso × temperatura e o peso × cor (rgb). */
const PD_SUMS: u32 = 5u;
/**
 * O ponto fixo das somas: 1/16384 de partícula por unidade — até ~131 mil partículas inteiras por nó sem estourar o
 * inteiro de 32 bits. A média de temperatura e de cor de um nó tem o erro do arredondamento de cada parcela (meia
 * unidade): com o peso 1/8 (a partícula no meio da célula), ~1 K a 1500 K; some na média de muitas partículas.
 */
const PD_SCALE: f32 = 16384.0;
/** A unidade da temperatura nas somas (K): a soma de peso × temperatura fica na faixa da do peso. */
const PD_KELVIN_UNIT: f32 = 8192.0;

fn pd_f32(word: u32) -> f32 {
    return bitcast<f32>(pd_body[word]);
}

fn pd_vec3(word: u32) -> vec3f {
    return vec3f(pd_f32(word), pd_f32(word + 1u), pd_f32(word + 2u));
}

fn pd_size() -> vec3u {
    return vec3u(pd_body[PD_SIZE], pd_body[PD_SIZE + 1u], pd_body[PD_SIZE + 2u]);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_deposit_main(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if (i >= pd_body[PD_COUNT]) { return; }
    if (pd_body[PD_LIFE] != NONE && (pd_life[(pd_body[PD_LIFE] + i) * 4u + 3u] & PARTICLE_ALIVE) == 0u) { return; }
    let slot = pd_body[PD_FIRST] + i;
    let base = slot * pd_body[PD_STRIDE];
    var block = vec3i(0);
    if (pd_body[PD_BLOCK] != NONE) { block = bitcast<vec4i>(particles[base + pd_body[PD_BLOCK]]).xyz; }
    let pos = particles[base + pd_body[PD_POS]].xyz;
    if (!all(abs(pos) < vec3f(1e30))) { return; }
    // A partícula a partir do centro do volume (em duas partes: a diferença exata).
    let center_block = vec3i(bitcast<i32>(pd_body[PD_CENTER_BLOCK]), bitcast<i32>(pd_body[PD_CENTER_BLOCK + 1u]),
        bitcast<i32>(pd_body[PD_CENTER_BLOCK + 2u]));
    let q = relative_point(block, pos, center_block, pd_vec3(PD_CENTER));
    let n = pd_size();
    let last = vec3f(n - vec3u(1u));
    let u = (q / (2.0 * pd_vec3(PD_EXTENT)) + 0.5) * last;
    if (any(u < vec3f(0.0)) || any(u > last)) { return; }
    let cell = min(vec3u(floor(u)), n - vec3u(2u));
    let f = u - vec3f(cell);
    let fields = pd_body[PD_FIELDS];
    var tint = vec4f(1.0);
    if (pd_body[PD_COLOR] != NONE) { tint = particles[base + pd_body[PD_COLOR]]; }
    let color = clamp(particle_look_color(slot, tint).rgb, vec3f(0.0), vec3f(1.0));
    let kelvin = clamp(particle_look_temperature(slot, pd_f32(PD_KELVIN)) / PD_KELVIN_UNIT, 0.0, 1.0);
    for (var k = 0u; k < 8u; k++) {
        let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
        let t = mix(vec3f(1.0) - f, f, vec3f(o));
        let w = t.x * t.y * t.z;
        let c = cell + o;
        let at = (c.x + n.x * (c.y + n.y * c.z)) * PD_SUMS;
        atomicAdd(&pd_sums[at], fixed_from_f32(w, PD_SCALE));
        if ((fields & PD_FIELD_TEMPERATURE) != 0u) {
            atomicAdd(&pd_sums[at + 1u], fixed_from_f32(w * kelvin, PD_SCALE));
        }
        if ((fields & PD_FIELD_COLOR) != 0u) {
            atomicAdd(&pd_sums[at + 2u], fixed_from_f32(w * color.r, PD_SCALE));
            atomicAdd(&pd_sums[at + 3u], fixed_from_f32(w * color.g, PD_SCALE));
            atomicAdd(&pd_sums[at + 4u], fixed_from_f32(w * color.b, PD_SCALE));
        }
    }
}
