// Requer: BLOCK_SIZE, time, water_coupling; coupling_region (leitura e escrita), coupling_counters, coupling_walls,
// shallow_water_state, shallow_water_ground.

// As partículas que enchem a caixa de meio lado `half` células em volta de `centre`, e o chão mais baixo dela.
fn coupling_fill_of(centre: vec2i, half: i32) -> vec2f {
    var needed = 0.0;
    var lowest = 3.0e38;
    for (var j = -half; j < half; j++) {
        for (var i = -half; i < half; i++) {
            let c = centre + vec2i(i, j);
            if (!coupling_inside(c)) { continue; }
            let k = u32(c.y) * shallow_water.width + u32(c.x);
            needed += floor(shallow_water_state[k].x * coupling_area() / coupling_volume());
            lowest = min(lowest, shallow_water_ground[k].x);
        }
    }
    return vec2f(needed, lowest);
}

// A caixa [lo, hi) para onde a região anda, vinda de [was_lo, was_hi): as partículas que as células que entram pedem, e
// o chão mais baixo da caixa nova. A caixa tem no máximo o lado pedido (`coupling.half`).
fn coupling_slide_of(lo: vec2i, hi: vec2i, was_lo: vec2i, was_hi: vec2i) -> vec2f {
    let span = min(hi - lo, vec2i(2 * i32(coupling.half)));
    var needed = 0.0;
    var lowest = 3.0e38;
    for (var j = 0; j < span.y; j++) {
        for (var i = 0; i < span.x; i++) {
            let c = lo + vec2i(i, j);
            if (!coupling_inside(c)) { continue; }
            let k = u32(c.y) * shallow_water.width + u32(c.x);
            lowest = min(lowest, shallow_water_ground[k].x);
            if (all(c >= was_lo) && all(c < was_hi)) { continue; }
            needed += floor(shallow_water_state[k].x * coupling_area() / coupling_volume());
        }
    }
    return vec2f(needed, lowest);
}

@compute @workgroup_size(1)
fn coupling_region_main() {
    let request = atomicExchange(&coupling_counters[COUPLING_REQUEST], 0u);
    let near = atomicExchange(&coupling_counters[COUPLING_NEAR], 0u);
    let alive = atomicExchange(&coupling_counters[COUPLING_ALIVE], 0u);
    // A velocidade média das partículas (m/s).
    let speed = f32(atomicExchange(&coupling_counters[COUPLING_SPEED], 0u)) / 1000.0 / f32(max(alive, 1u));
    let asked = (request >> 22u) > 0u;
    // O pedido de um toque (o de uma queda, de prioridade menor, não conta como negado: ela segue com a lâmina).
    let touch = (request >> 22u) >= 512u;
    let cell = request & 0x3fffffu;
    let at = vec2i(i32(cell % shallow_water.width), i32(cell / shallow_water.width));
    // O pedido de proximidade: a célula perto da vista para onde a caixa vai.
    let follows = coupling.follow > 0.0 && (near >> 22u) > 0u;
    let goal_cell = near & 0x3fffffu;
    let goal = vec2i(i32(goal_cell % shallow_water.width), i32(goal_cell / shallow_water.width));
    let size = vec2i(i32(shallow_water.width), i32(shallow_water.height));
    var region = coupling_region;
    region.shift = vec2i(0);
    if (region.state == COUPLING_DISSOLVING) {
        // As partículas foram retiradas no quadro que passou: as células voltam às águas rasas neste.
        region.state = COUPLING_IDLE;
        region.lo = vec2i(0);
        region.hi = vec2i(0);
    } else if (region.state == COUPLING_ACTIVE) {
        region.age += 1u;
        let touched = asked && all(at >= region.lo) && all(at < region.hi);
        if (touch && !touched) { atomicAdd(&coupling_counters[COUPLING_DENIED], 1u); }
        // A caixa anda atrás do pedido de proximidade: uma célula por quadro em cada eixo, quando o centro dela está a
        // duas ou mais dele (com menos, fica: o pedido oscila de uma célula entre quadros), sem sair do domínio e sem
        // deixar de fora o toque do quadro. As células que entram têm de caber no orçamento de partículas (as que saem
        // só devolvem as vagas depois): não cabendo nos dois eixos, anda num só.
        var slide = vec2i(0);
        var floor_at = region.floor;
        if (follows) {
            let gap = goal - (region.lo + region.hi) / 2;
            var want = select(vec2i(0), sign(gap), abs(gap) >= vec2i(2));
            want = clamp(want, -region.lo, size - region.hi);
            let keeps = (at >= region.lo + want) & (at < region.hi + want);
            want = select(vec2i(0), want, vec2<bool>(!touched) | keeps);
            let tries = array<vec2i, 3>(want, vec2i(want.x, 0), vec2i(0, want.y));
            for (var k = 0; k < 3; k++) {
                let step = tries[k];
                if (all(step == vec2i(0))) { continue; }
                let fill = coupling_slide_of(region.lo + step, region.hi + step, region.lo, region.hi);
                if (f32(alive) + fill.x <= f32(coupling.capacity)) {
                    slide = step;
                    floor_at = fill.y;
                    break;
                }
            }
        }
        // A vista perto segura a região como o toque: o pedido de proximidade dentro da caixa (já andada).
        let followed = follows && all(goal >= region.lo + slide) && all(goal < region.hi + slide);
        // A calma conta em passos da física (o quadro lento dá vários de uma vez).
        region.calm = select(region.calm + max(time.steps, 1u), 0u,
            touched || followed || speed > coupling.calm_speed);
        if (region.calm >= coupling.calm_frames) {
            region.state = COUPLING_DISSOLVING;
        } else {
            region.lo += slide;
            region.hi += slide;
            region.shift = slide;
            region.floor = floor_at;
        }
    } else if (asked || follows) {
        // Onde nasce: no toque; sem toque, no pedido de proximidade; sem ele, na borda da queda.
        let seed = select(at, goal, follows && !touch);
        // A maior caixa que o orçamento de partículas enche, até o raio pedido; nenhuma cabe: o pedido é negado.
        var half = i32(coupling.half);
        var fill = coupling_fill_of(seed, half);
        while (half > 2 && fill.x > f32(coupling.capacity)) {
            half -= 1;
            fill = coupling_fill_of(seed, half);
        }
        if (fill.x <= f32(coupling.capacity) && fill.x > 0.0) {
            region.lo = clamp(seed - vec2i(half), vec2i(0), size);
            region.hi = clamp(seed + vec2i(half), vec2i(0), size);
            region.state = COUPLING_ACTIVE;
            region.calm = 0u;
            region.age = 0u;
            region.floor = fill.y;
        } else if (touch) {
            atomicAdd(&coupling_counters[COUPLING_DENIED], 1u);
        }
    }
    region.alive = alive;
    region.denied = f32(atomicLoad(&coupling_counters[COUPLING_DENIED]));
    coupling_region = region;
    // As paredes do domínio das partículas: as faces de fora das células da borda, relativas à âncora; o chão mais
    // baixo da caixa (o relevo acima dele é collider). Sem região, uma caixa vazia.
    let shift = vec3f(coupling.anchor.xyz) * BLOCK_SIZE;
    let lo = shallow_water.origin + (vec2f(region.lo) - 0.5) * shallow_water.cell;
    let hi = shallow_water.origin + (vec2f(region.hi) - 0.5) * shallow_water.cell;
    coupling_walls.low = vec4f(vec3f(lo.x, region.floor, lo.y) - shift, 0.0);
    coupling_walls.high = vec4f(vec3f(hi.x, 3.0e38, hi.y) - shift, 0.0);
}
