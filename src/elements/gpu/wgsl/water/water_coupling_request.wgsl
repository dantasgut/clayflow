// Requer: WORKGROUP_SIZE, BLOCK_SIZE, ray_reference, water_coupling; shallow_water_wake, coupling_counters,
// shallow_water_state, shallow_water_ground.

// A vazão por metro de borda (m²/s) com que a célula `c` despeja numa queda: a célula molhada com uma vizinha de
// superfície abaixo do chão dela por mais de uma célula e meia (o mesmo degrau da lâmina da queda, `brink`) sai na
// velocidade crítica, h √(g h). Zero onde não há queda.
fn coupling_fall_of(c: vec2i, i: u32) -> f32 {
    let depth = shallow_water_state[i].x;
    if (depth <= shallow_water.dry) { return 0.0; }
    let bed = shallow_water_ground[i].x;
    let steep = 1.5 * shallow_water.cell;
    let sides = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1));
    for (var k = 0; k < 4; k++) {
        let n = c + sides[k];
        if (!coupling_inside(n)) { continue; }
        let j = u32(n.y) * shallow_water.width + u32(n.x);
        if (shallow_water_ground[j].x + shallow_water_state[j].x < bed - steep) {
            return depth * sqrt(shallow_water.gravity * depth);
        }
    }
    return 0.0;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn coupling_request_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (i >= coupling_cell_count()) { return; }
    let c = vec2i(i32(i % shallow_water.width), i32(i / shallow_water.width));
    // O volume que os cascos deslocaram na célula no quadro (a escala fina da esteira: 2²⁴ por m³).
    let moved = abs(f32(atomicLoad(&shallow_water_wake[4u * i + 3u]))) / 16777216.0;
    // A prioridade do pedido (10 bits): o toque de um corpo vale mais que a borda de uma queda (spec 050, T083: perto
    // da vista a água da queda é de partículas); entre as bordas, a de maior vazão — o meio do rio.
    var priority = 0u;
    if (moved >= coupling.trigger) {
        priority = 512u + u32(clamp(moved / coupling.trigger, 1.0, 511.0));
    } else {
        let fall = coupling_fall_of(c, i);
        if (fall > 0.0) { priority = 1u + u32(clamp(100.0 * fall, 0.0, 510.0)); }
    }
    let depth = shallow_water_state[i].x;
    let near = coupling.follow > 0.0 && depth > shallow_water.dry;
    if (priority == 0u && !near) { return; }
    let at = shallow_water.origin + vec2f(c) * shallow_water.cell;
    let view = ray_reference();
    let eye = vec3f(view.block.xyz) * BLOCK_SIZE + view.origin;
    let ground = shallow_water_ground[i].x + depth;
    let away = distance(eye, vec3f(at.x, ground, at.y));
    // Longe das vistas: a água ampla fica com a onda da esteira e com a lâmina da queda, sem partículas.
    if (priority > 0u && away <= coupling.reach) {
        atomicMax(&coupling_counters[COUPLING_REQUEST], (priority << 22u) | (i & 0x3fffffu));
    }
    // O pedido de proximidade: a célula molhada a menos de `follow` da vista. Vale mais a mais perto no plano (a
    // distância no plano cresce já ao lado do ponto debaixo da vista; a do espaço, quase nada) e a mais funda — a
    // profundidade de uma célula de lado vale metade, a água funda vale inteira: o meio do canal perto da câmera.
    if (near && away < coupling.follow) {
        let close = 1.0 - min(distance(eye.xz, at) / coupling.follow, 1.0);
        let deep = depth / (depth + shallow_water.cell);
        let score = 1u + u32(1022.0 * close * deep);
        atomicMax(&coupling_counters[COUPLING_NEAR], (score << 22u) | (i & 0x3fffffu));
    }
}
