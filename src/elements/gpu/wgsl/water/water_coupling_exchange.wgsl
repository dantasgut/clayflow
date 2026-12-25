// Requer: WORKGROUP_SIZE, BLOCK_SIZE, PARTICLE_ALIVE, water_coupling, water_coupling_region; coupling_cells,
// coupling_counters, coupling_free, coupling_particles, coupling_life, coupling_held, shallow_water_state,
// shallow_water_ground.

// Toma `n` vagas: da pilha das devolvidas, ou das nunca usadas. Devolve a primeira posição na pilha (com `stacked`) ou
// o primeiro índice novo; −1 sem vaga (o orçamento acabou).
struct CouplingSlots { first: i32, stacked: bool }

fn coupling_take(n: u32) -> CouplingSlots {
    let top = atomicSub(&coupling_counters[COUPLING_STACK], n);
    if (top >= n && top <= coupling.capacity) { return CouplingSlots(i32(top - n), true); }
    atomicAdd(&coupling_counters[COUPLING_STACK], n);
    let fresh = atomicAdd(&coupling_counters[COUPLING_FRESH], n);
    if (fresh + n <= coupling.capacity) { return CouplingSlots(i32(fresh), false); }
    atomicSub(&coupling_counters[COUPLING_FRESH], n);
    atomicAdd(&coupling_counters[COUPLING_DENIED], 1u);
    return CouplingSlots(-1, false);
}

// A partícula `j` da coluna da célula de centro `centre` e chão `bed` nasce na vaga `slot`, com a velocidade `v`: as
// camadas de `per_side`² partículas, de baixo para cima.
fn coupling_birth(slot: u32, j: u32, centre: vec2f, bed: f32, v: vec2f) {
    let m = coupling.per_side;
    let layer = j / (m * m);
    let k = j % (m * m);
    let step = shallow_water.cell / f32(m);
    let offset = (vec2f(f32(k % m), f32(k / m)) + 0.5) * step - 0.5 * shallow_water.cell;
    let world = vec3f(centre.x + offset.x, bed + (f32(layer) + 0.5) * coupling.spacing, centre.y + offset.y);
    let pos = world - vec3f(coupling.anchor.xyz) * BLOCK_SIZE;
    let i = coupling.first + slot;
    let record = coupling_particles[i].block.w;
    coupling_particles[i].pos = vec4f(pos, 0.0);
    coupling_particles[i].posOld = vec4f(pos, 0.0);
    coupling_particles[i].vel = vec4f(v.x, 0.0, v.y, 0.0);
    coupling_particles[i].curl = vec4f(0.0);
    coupling_particles[i].contact = vec4f(0.0);
    coupling_particles[i].block = vec4i(coupling.anchor.xyz, record);
    coupling_particles[i].pressure = 0.0;
    coupling_particles[i].wake = 0u;
    coupling_life[i] = ParticleLife(0.0, 0.0, slot, PARTICLE_ALIVE);
}

// Faz nascer `n` partículas na coluna da célula, a partir da posição `start` nela. Devolve quantas nasceram.
fn coupling_spawn(n: u32, start: u32, centre: vec2f, bed: f32, v: vec2f) -> u32 {
    if (n == 0u) { return 0u; }
    let slots = coupling_take(n);
    if (slots.first < 0) { return 0u; }
    for (var j = 0u; j < n; j++) {
        var slot = u32(slots.first) + j;
        if (slots.stacked) { slot = coupling_free[slot]; }
        coupling_birth(slot, start + j, centre, bed, v);
    }
    return n;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn coupling_exchange_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (i >= coupling_cell_count()) { return; }
    let c = vec2i(i32(i % shallow_water.width), i32(i / shallow_water.width));
    var held = coupling_held[i];
    let volume = coupling_volume();
    let area = coupling_area();
    var count = atomicLoad(&coupling_cells[4u * i + COUPLING_COUNT]);
    // As retiradas que a troca pediu no quadro passado e foram feitas voltam ao volume da célula.
    let left = max(atomicLoad(&coupling_cells[4u * i + COUPLING_QUOTA]), 0);
    held.y += (held.z - f32(left)) * volume;
    held.z = 0.0;
    atomicStore(&coupling_cells[4u * i + COUPLING_QUOTA], 0);
    let returned = atomicExchange(&coupling_cells[4u * i + COUPLING_RETURNED], 0);
    held.y += f32(returned) * volume;
    if (!coupling_in_region(c)) {
        if (held.x <= 0.0) {
            // Uma partícula retirada fora da região (passou por cima da borda): a água dela entra na coluna da célula.
            if (returned > 0) {
                coupling_held[i] = vec4f(1.0 + shallow_water_state[i].x + f32(returned) * volume / area, 0.0, 0.0, 1.0);
            }
            return;
        }
        // A célula saiu da região: neste quadro a profundidade dela é a da água que sobrou (as partículas devolvidas e o
        // resto); no seguinte, volta às águas rasas.
        if (held.w > 0.0) {
            coupling_held[i] = vec4f(0.0);
        } else {
            coupling_held[i] = vec4f(1.0 + max(0.0, f32(count) * volume + held.y) / area, 0.0, 0.0, 1.0);
        }
        return;
    }
    let centre = shallow_water.origin + vec2f(c) * shallow_water.cell;
    let bed = shallow_water_ground[i].x;
    let east = select(0.0, shallow_water_state[i + 1u].y, c.x + 1 < i32(shallow_water.width));
    let north = select(0.0, shallow_water_state[i + shallow_water.width].z, c.y + 1 < i32(shallow_water.height));
    let v = 0.5 * vec2f(shallow_water_state[i].y + east, shallow_water_state[i].z + north);
    if (held.x <= 0.0) {
        // A célula entrou na região: a água dela (sem o volume dos cascos, que as partículas passam a sentir) vira a
        // coluna de partículas; o que não completa uma partícula fica no resto.
        let water = max(0.0, shallow_water_state[i].x * area - shallow_water_state[i].w);
        let n = u32(floor(water / volume));
        let born = coupling_spawn(n, 0u, centre, bed, v);
        held = vec4f(1.0, water - f32(born) * volume, 0.0, 0.0);
        count = i32(born);
    } else if (coupling_region.state == COUPLING_ACTIVE) {
        // A troca: o volume que as águas rasas fizeram entrar vira partículas no topo da coluna; o que fizeram sair,
        // partículas a retirar.
        let owed = i32(trunc(held.y / volume));
        if (owed > 0) {
            let born = coupling_spawn(u32(min(owed, COUPLING_BIRTHS)), u32(count), centre, bed, v);
            held.y -= f32(born) * volume;
            count += i32(born);
        } else if (owed < 0) {
            let quota = min(-owed, count);
            atomicStore(&coupling_cells[4u * i + COUPLING_QUOTA], quota);
            held.z = f32(quota);
        }
    }
    held.x = 1.0 + max(0.0, f32(count) * volume + held.y) / area;
    coupling_held[i] = held;
}
