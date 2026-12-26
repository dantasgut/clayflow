// Requer: WORKGROUP_SIZE, BLOCK_SIZE, PARTICLE_ALIVE, time, water_coupling, water_coupling_region; coupling_cells,
// coupling_counters, coupling_free, coupling_particles, coupling_life, coupling_held, shallow_water_state,
// shallow_water_ground, coupling_foam.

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

// A partícula de posição `at` (mundo) nasce na vaga `slot`, com a velocidade `v`.
fn coupling_birth(slot: u32, at: vec3f, v: vec2f) {
    let pos = at - vec3f(coupling.anchor.xyz) * BLOCK_SIZE;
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

// O lugar `k` da camada de `per_side`² partículas da célula de centro `centre`.
fn coupling_place(k: u32, centre: vec2f) -> vec2f {
    let m = coupling.per_side;
    let step = shallow_water.cell / f32(m);
    return centre + (vec2f(f32(k % m), f32((k / m) % m)) + 0.5) * step - 0.5 * shallow_water.cell;
}

// Faz nascer `n` partículas na célula de centro `centre`. Com `column`, a coluna inteira a partir do chão `base`, em
// camadas; sem, sobre a água que há — logo acima da altura `base` (o topo da coluna da célula), em lugares da camada
// que mudam a cada quadro e só se repetem quando as de antes já caíram:
// a partícula que entra pela troca não nasce dentro de outra (nascida dentro, o solver as separava de uma vez e a
// água saltava em gotas, quadro após quadro). Devolve quantas nasceram.
fn coupling_spawn(n: u32, centre: vec2f, base: f32, column: bool, v: vec2f) -> u32 {
    if (n == 0u) { return 0u; }
    let slots = coupling_take(n);
    if (slots.first < 0) { return 0u; }
    let m = coupling.per_side;
    for (var j = 0u; j < n; j++) {
        var slot = u32(slots.first) + j;
        if (slots.stacked) { slot = coupling_free[slot]; }
        var at = vec3f(0.0);
        if (column) {
            let xz = coupling_place(j, centre);
            at = vec3f(xz.x, base + (f32(j / (m * m)) + 0.5) * coupling.spacing, xz.y);
        } else {
            // As do mesmo quadro (o quadro lento dá vários passos de uma vez) em lugares seguidos da camada; passando
            // de uma camada, na de cima.
            let xz = coupling_place(u32(COUPLING_BIRTHS) * coupling_region.age + j, centre);
            at = vec3f(xz.x, base + (f32(j / (m * m)) + 0.5) * coupling.spacing, xz.y);
        }
        coupling_birth(slot, at, v);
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
    var count = atomicLoad(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_COUNT]);
    // As retiradas que a troca pediu no quadro passado e foram feitas voltam ao volume da célula.
    let left = max(atomicLoad(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_QUOTA]), 0);
    held.y += (held.z - f32(left)) * volume;
    held.z = 0.0;
    atomicStore(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_QUOTA], 0);
    let returned = atomicExchange(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_RETURNED], 0);
    held.y += f32(returned) * volume;
    if (!coupling_in_region(c)) {
        if (held.x <= 0.0) {
            if (held.w > 0.0) {
                // A célula que saiu no quadro passado já voltou às águas rasas (o passo delas a soltou); as partículas
                // dela retiradas então já estavam na água que ela levou.
                coupling_held[i] = vec4f(0.0);
            } else if (returned > 0) {
                // Uma partícula retirada fora da região (passou por cima da borda): a água dela entra na coluna da
                // célula.
                coupling_held[i] = vec4f(1.0 + shallow_water_state[i].x + f32(returned) * volume / area, 0.0, 0.0, 1.0);
            }
            return;
        }
        // A célula saiu da região (desfeita, ou a caixa andou): a profundidade dela é a da água que sobrou (as partículas
        // que a contagem viu nela — retiradas neste quadro, ou devolvidas no passado ao desfazer — e o resto), e o
        // primeiro passo das águas rasas a solta com essa profundidade (a marca em w). Ainda marcada: o passo não rodou.
        if (held.w <= 0.0) {
            coupling_held[i] = vec4f(1.0 + max(0.0, f32(count) * volume + held.y) / area, 0.0, 0.0, 1.0);
        }
        return;
    }
    let centre = shallow_water.origin + vec2f(c) * shallow_water.cell;
    let bed = shallow_water_ground[i].x;
    let east = select(0.0, shallow_water_state[i + 1u].y, c.x + 1 < i32(shallow_water.width));
    let north = select(0.0, shallow_water_state[i + shallow_water.width].z, c.y + 1 < i32(shallow_water.height));
    var v = 0.5 * vec2f(shallow_water_state[i].y + east, shallow_water_state[i].z + north);
    // A partícula nasce com a velocidade das águas rasas na célula, até duas vezes a da onda ali (Froude 2, a
    // profundidade de pelo menos uma partícula): na lâmina fina e na célula de um degrau a velocidade das águas rasas é
    // a vazão sobre quase nada — dezenas de m/s —, e as que nasciam com ela atravessavam a região pelo ar (o jato
    // contínuo rente à parede da caixa, no alto do paredão, e o arranque violento ao nascer a região).
    let limit = 2.0 * sqrt(shallow_water.gravity * max(shallow_water_state[i].x, coupling.spacing));
    let speed = length(v);
    if (speed > limit) { v *= limit / speed; }
    if (held.x <= 0.0) {
        // A célula entrou na região (ao nascer, ou com a caixa andando): a água dela (sem o volume dos cascos, que as
        // partículas passam a sentir) vira a coluna de partículas; o que não completa uma partícula fica no resto.
        let water = max(0.0, shallow_water_state[i].x * area - shallow_water_state[i].w);
        let n = u32(floor(water / volume));
        let born = coupling_spawn(n, centre, bed, true, v);
        held = vec4f(1.0, water - f32(born) * volume, 0.0, 0.0);
        count = i32(born);
    } else if (coupling_region.state == COUPLING_ACTIVE) {
        // A troca: o volume que as águas rasas fizeram entrar vira partículas no topo da coluna; o que fizeram sair,
        // partículas a retirar.
        // Só quando o volume acumulado passa de meia camada: a contagem de partículas de uma célula oscila de quadro a
        // quadro, o fluxo da borda oscila com ela, e sem a folga a região trocava partículas sem parar (nascendo, elas
        // se viam como colunas sobre a água).
        let slack = i32(coupling.per_side * coupling.per_side / 2u);
        var owed = i32(trunc(held.y / volume));
        if (abs(owed) < slack) { owed = 0; }
        if (owed > 0) {
            // Sobre a partícula mais alta da célula (medida na contagem), não sobre a altura que a contagem daria em
            // camadas cheias: com água caindo pela célula, ou empilhada pelo impacto, a conta punha a que nasce
            // dentro de outras, e o solver as separava de uma vez — uma coluna de gotas subindo ao céu naquele ponto.
            var top = bed;
            var clear = true;
            if (count > 0) {
                let peak = f32(atomicLoad(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_TOP])) / 1000.0
                    + f32(coupling.anchor.y) * BLOCK_SIZE;
                top = max(bed, peak + 0.5 * coupling.spacing);
                // A mais alta bem acima da coluna que a contagem dá (três camadas) é uma gota solta passando pela
                // célula (o respingo): o nascimento espera ela sair. Nascendo junto dela, as do quadro viravam a mais
                // alta do seguinte e a entrada do rio subia numa coluna fina, quadro a quadro; nascendo debaixo dela,
                // pela conta das camadas, caíam dentro de outras e o solver as atirava ao céu.
                let layers = ceil(f32(count) / f32(coupling.per_side * coupling.per_side)) + 3.0;
                clear = top <= bed + layers * coupling.spacing;
            }
            // Na célula ao pé de um degrau (uma queda) o relevo de verdade passa do chão dela: nasce acima da vizinha
            // mais alta, fora da rocha.
            let sides = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1));
            for (var k = 0; k < 4; k++) {
                let n = c + sides[k];
                if (!coupling_inside(n)) { continue; }
                let rim = shallow_water_ground[u32(n.y) * shallow_water.width + u32(n.x)].x;
                if (rim > bed + 1.5 * shallow_water.cell) { top = max(top, rim); }
            }
            // O teto é uma camada da célula por passo da física: as águas rasas acumularam o volume de todos os passos do
            // quadro, e as que nascem no mesmo quadro ficam em lugares seguidos, camada sobre camada, acima da mais
            // alta. O teto de antes, 2 por quadro, ficava abaixo do que um rio estreito traz (6 m³/s num leito de 4 m
            // são 2,7 partículas por passo em cada célula da entrada), e valia por quadro: com 4 passos no quadro, um
            // quarto disso.
            let births = i32(coupling.per_side * coupling.per_side * max(time.steps, 1u));
            let born = coupling_spawn(u32(select(0, min(owed, births), clear)), centre, top, false, v);
            held.y -= f32(born) * volume;
            count += i32(born);
        } else if (owed < 0) {
            let quota = min(-owed, count);
            atomicStore(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_QUOTA], quota);
            held.z = f32(quota);
        }
    }
    held.x = 1.0 + max(0.0, f32(count) * volume + held.y) / area;
    coupling_held[i] = held;
    // A espuma da célula (spec 050, T077): a água agitada das partículas (a velocidade média delas, de 0,3 a 1,5 m/s)
    // a põe; fica na água ampla quando a região se desfaz, e decai lá.
    let stir = f32(atomicLoad(&coupling_cells[COUPLING_CELL_WORDS * i + COUPLING_STIR])) / 1000.0 / f32(max(count, 1));
    let froth = clamp((stir - 0.3) / 1.2, 0.0, 1.0);
    coupling_foam[i].x = max(0.98 * coupling_foam[i].x, froth);
}
