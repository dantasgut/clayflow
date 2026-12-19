// O descarte das partículas pela GPU (spec 034, T060d): o predicado da compactação estável (`Compaction`) de um corpo —
// a partícula `i` do corpo fica na lista do desenho se a esfera dela (o raio do sprite) toca o tronco da vista e, com a
// hierarquia de profundidade deste quadro montada pelo desenho principal (`dc_hzb`, a série do `ForwardFlow`), não está
// escondida atrás do que ele desenhou. O valor é o índice da partícula no corpo; o sprite lê `particle_list[instância]`.
// A partícula morta (a marca da vida, spec 047, T012) nunca entra, nem com o descarte desligado.
// Requer: cull_test, cameras, particle_material_radius e particle_material_extent (o módulo do material), particles, pc_body, pc_life, pc_cull_state, dc_hzb,
// PARTICLE_ALIVE, particle_look_radius (o módulo do desenho do layout dos atributos do corpo).

/** Palavras de `pc_body` (escritas pela CPU quando o corpo, o material ou o descarte mudam). */
const PC_FIRST: u32 = 0u;
const PC_STRIDE: u32 = 1u;
const PC_POS: u32 = 2u;
const PC_MATERIAL: u32 = 3u;
/** O deslocamento do bloco da posição (spec 044), `NONE` sem ele. */
const PC_BLOCK: u32 = 4u;
const PC_FLAGS: u32 = 5u;
const PC_HZB: u32 = 6u;
/** A hierarquia deste quadro vale (1): copiado pela CPU no fluxo de comandos, antes da compactação. */
const PC_HZB_VALID: u32 = 9u;
/** O primeiro slot do corpo no pool da vida (`ParticleLife`, 4 palavras por partícula), `NONE` sem ela. */
const PC_LIFE: u32 = 10u;
/** Bit de `PC_FLAGS`: o descarte desligado (`FrameTargets.culling`): todas as partículas entram, na ordem. */
const PC_KEEP_ALL: u32 = 1u;
/** O estado das medidas do descarte (`DC_STAT_STATE`) e o bit da hierarquia montada neste quadro (`DC_BUILD`). */
const PC_DC_STATE: u32 = 3u;
const PC_DC_BUILD: u32 = 1u;

fn compact_keep(i: u32) -> bool {
    if (pc_body[PC_LIFE] != NONE && (pc_life[(pc_body[PC_LIFE] + i) * 4u + 3u] & PARTICLE_ALIVE) == 0u) {
        return false;
    }
    if ((pc_body[PC_FLAGS] & PC_KEEP_ALL) != 0u) { return true; }
    // A partícula em duas partes (spec 044): no referencial da câmera pela diferença exata.
    let base = (pc_body[PC_FIRST] + i) * pc_body[PC_STRIDE];
    var block = vec3i(0);
    if (pc_body[PC_BLOCK] != NONE) { block = bitcast<vec4i>(particles[base + pc_body[PC_BLOCK]]).xyz; }
    let center = relative_point(block, particles[base + pc_body[PC_POS]].xyz,
        cameras[active_camera.slot].block.xyz, cameras[active_camera.slot].origin.xyz);
    // Posição não finita (explosão numérica): o sprite não seria desenhado.
    if (!all(abs(center) < vec3f(1e30))) { return false; }
    // O raio da partícula (spec 047, T035): o atributo `size` dela, ou o do material.
    // (`particle_material_*`: o módulo do material — o cartão girado cobre a meia-diagonal do retângulo.)
    let material = pc_body[PC_MATERIAL];
    let e = vec3f(particle_look_radius(pc_body[PC_FIRST] + i, particle_material_radius(material))
        * particle_material_extent(material));
    let vp = cameras[active_camera.slot].viewProjection;
    if (cull_outside(vp, center, e)) { return false; }
    // A oclusão só com a hierarquia montada neste quadro: `PC_HZB_VALID` diz que o desenho principal gravou a série
    // neste quadro (a CPU copia no fluxo de comandos), e o estado dele, que a GPU a montou.
    if (pc_body[PC_HZB_VALID] == 0u || (pc_cull_state[PC_DC_STATE] & PC_DC_BUILD) == 0u) { return true; }
    let r = hzb_rect(vec3u(pc_body[PC_HZB], pc_body[PC_HZB + 1u], pc_body[PC_HZB + 2u]), vp, center, e);
    if (!r.test) { return true; }
    let far = min(
        min(dc_hzb[r.offset + r.y.x * r.width + r.x.x], dc_hzb[r.offset + r.y.x * r.width + r.x.y]),
        min(dc_hzb[r.offset + r.y.y * r.width + r.x.x], dc_hzb[r.offset + r.y.y * r.width + r.x.y]),
    );
    return r.near >= far * (1.0 - CULL_DEPTH_BIAS);
}

fn compact_value(i: u32) -> u32 {
    return i;
}
