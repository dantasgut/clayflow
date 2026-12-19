// O histórico de posições das partículas de um corpo de material de rastro (spec 047, T041): a cada quadro, a fatia
// nova da série (`pt_out`) sai da anterior (`pt_prev`). Por partícula, `TRAIL_POINTS + 1` registros: o primeiro guarda o
// bloco em que os pontos estão (xyz, os bits de um `vec3i`) e o relógio do rastro (w, s); os outros, os pontos locais a
// esse bloco, do mais novo ao mais velho. O ponto 0 é sempre a posição de agora; a cada `intervalo` de tempo simulado
// os pontos andam uma casa (o rastro dura `intervalo × (TRAIL_POINTS − 1)`, a qualquer taxa de quadros). Quando a
// partícula muda de bloco, os pontos são levados ao bloco novo (a fita não quebra). A partícula recém-nascida (a idade
// dentro do tempo do quadro), a de posição não finita e o primeiro quadro da série (`PT_RESET`) começam com todos os
// pontos na posição de agora: nenhum risco do lugar onde a partícula anterior do slot morreu.
// Requer: time, particles, pt_body, pt_life, pt_prev, pt_out, position_block (BLOCK_SIZE).

/** Pontos do histórico por partícula (o mesmo do desenho). */
override TRAIL_POINTS: u32 = 16u;

/** Palavras de `pt_body` (escritas pela CPU quando o corpo muda). */
const PT_FIRST: u32 = 0u;
const PT_STRIDE: u32 = 1u;
const PT_POS: u32 = 2u;
/** O deslocamento do bloco da posição (spec 044), `NONE` sem ele. */
const PT_BLOCK: u32 = 3u;
/** O primeiro slot do corpo no pool da vida (4 palavras por partícula: a idade na primeira), `NONE` sem ela. */
const PT_LIFE: u32 = 4u;
/** A série recomeça (1): a fatia anterior não vale. Copiado pela CPU no fluxo de comandos. */
const PT_RESET: u32 = 5u;
/** O tempo entre dois pontos (os bits de um `f32`, s). */
const PT_INTERVAL: u32 = 6u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_trail_update_main(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    let per = TRAIL_POINTS + 1u;
    if ((i + 1u) * per > arrayLength(&pt_out)) { return; }
    let o = i * per;
    let base = (pt_body[PT_FIRST] + i) * pt_body[PT_STRIDE];
    var block = vec3i(0);
    if (pt_body[PT_BLOCK] != NONE) { block = bitcast<vec4i>(particles[base + pt_body[PT_BLOCK]]).xyz; }
    let pos = particles[base + pt_body[PT_POS]].xyz;
    let elapsed = f32(time.steps) * time.stepDt;
    var fresh = pt_body[PT_RESET] != 0u || !all(abs(pos) < vec3f(1e30));
    if (pt_body[PT_LIFE] != NONE) {
        fresh = fresh || bitcast<f32>(pt_life[(pt_body[PT_LIFE] + i) * 4u]) <= elapsed;
    }
    if (fresh) {
        pt_out[o] = vec4f(bitcast<vec3f>(block), 0.0);
        for (var j = 1u; j < per; j++) { pt_out[o + j] = vec4f(pos, 1.0); }
        return;
    }
    let head = pt_prev[o];
    // Os pontos estão no bloco de quando foram gravados: levados ao de agora.
    let shift = vec3f(bitcast<vec3i>(head.xyz) - block) * BLOCK_SIZE;
    let interval = bitcast<f32>(pt_body[PT_INTERVAL]);
    var clock = head.w + elapsed;
    let push = clock >= interval;
    if (push) { clock = min(clock - interval, interval); }
    pt_out[o] = vec4f(bitcast<vec3f>(block), clock);
    pt_out[o + 1u] = vec4f(pos, 1.0);
    for (var j = 2u; j < per; j++) {
        let source = select(j, j - 1u, push);
        pt_out[o + j] = vec4f(pt_prev[o + source].xyz + shift, 1.0);
    }
}
