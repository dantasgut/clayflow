// O passo das partículas que interagem aos pares (spec 047, T078–T080): Verlet de velocidade, com o termostato no meio
// (BAOAB). Por passo, dois despachos por partícula:
//   - `pair_move_main`: o meio passo da velocidade pela aceleração guardada, meio passo da posição, o termostato (se
//     há), a outra metade da posição e os limites do domínio;
//   - `pair_forces_main`: as forças nas posições novas — os vizinhos pelas células da grade em volta da partícula —, a
//     aceleração, a parte dela na energia potencial e a taxa de calor; e o segundo meio passo da velocidade. As
//     partículas ligadas a ela (as exclusões, T091) não entram pelo par; as forças das ligações, somadas antes pelos
//     programas delas (`pair_bonded.wgsl`), entram aqui.
// `pair_prime_main` calcula só as forças (o começo de cada quadro: vale também para o corpo que acabou de entrar).
// A grade de vizinhos é a de pontos do motor (a tabela por células), feita uma vez por quadro com células do maior
// corte mais a folga: os vizinhos de uma partícula estão nas células que cobrem [p − célula, p + célula] em cada eixo,
// dando a volta nos eixos periódicos; a distância é a das posições do passo (pela imagem mais próxima). `pair_bin_main`
// guarda a posição de cada partícula quando a grade é feita, e `pair_check_main`, no fim do quadro, o maior
// deslocamento desde então (`pair_stats`): a grade vale enquanto ele não passa de meia folga.
// Requer: WORKGROUP_SIZE, NONE, pair, pair_particles, pair_table, pair_cell_start, pair_cell_count, pair_cell_items,
// pair_origin, pair_stats, ns_table_cell, pair_force_point_types, pair_builtin, pair_force_custom, pair_drift,
// pair_kick, pair_thermostat, PAIR_SPECIES_LIMIT, pair_exclusions, PAIR_EXCLUSION_LIMIT, pair_take.

const PAIR_STAT_STEPS: u32 = 0u;
const PAIR_STAT_MOVED: u32 = 1u;

fn pair_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

/** A partícula `i` está no passo (o registro dela é de um corpo vivo)? */
fn pair_present(i: u32) -> bool {
    return i < pair.grid.w && pair_particles[i].vel.w > 0.0;
}

/** A célula da grade (por eixo) do ponto `p`, dentro da grade. */
fn pair_cell(p: vec3f) -> vec3i {
    let q = vec3i(floor((p - pair.box_min.xyz) / pair.box_min.w));
    return clamp(q, vec3i(0), vec3i(pair.grid.xyz) - vec3i(1));
}

/** A partícula `j` está entre as `count` exclusões a partir de `first` (as ligadas à partícula, T091)? */
fn pair_excluded(first: u32, count: u32, j: u32) -> bool {
    for (var n = 0u; n < min(count, PAIR_EXCLUSION_LIMIT); n++) {
        if (pair_exclusions[first + n].other == j) { return true; }
    }
    return false;
}

/** As forças na partícula `i`: grava a aceleração, a parte dela na energia potencial e a taxa de calor. */
fn pair_accumulate(i: u32) {
    let me = pair_particles[i];
    let a = PairSide(u32(me.pos.w), me.vel.w, me.aux.z, me.aux.x);
    let cell = pair.box_min.w;
    let dims = vec3i(pair.grid.xyz);
    // As células que cobrem [p − célula, p + célula] em cada eixo: a primeira e quantas (dando a volta no periódico).
    var first = vec3i(0);
    var span = vec3i(1);
    let rel = me.pos.xyz - pair.box_min.xyz;
    for (var k = 0u; k < 3u; k++) {
        if (pair_periodic(k)) {
            let lo = pair_cell(pair_wrap(rel - vec3f(cell)) + pair.box_min.xyz)[k];
            let hi = pair_cell(pair_wrap(rel + vec3f(cell)) + pair.box_min.xyz)[k];
            first[k] = lo;
            // A faixa tem dois lados de célula: toca ao menos três células. A primeira igual à última é a volta inteira.
            span[k] = select((hi - lo + dims[k]) % dims[k] + 1, dims[k], hi == lo);
        } else {
            let lo = pair_cell(me.pos.xyz - vec3f(cell))[k];
            let hi = pair_cell(me.pos.xyz + vec3f(cell))[k];
            first[k] = lo;
            span[k] = hi - lo + 1;
        }
    }
    var force = vec3f(0.0);
    var energy = 0.0;
    var heat = 0.0;
    for (var z = 0; z < span.z; z++) {
        for (var y = 0; y < span.y; y++) {
            for (var x = 0; x < span.x; x++) {
                let q = (first + vec3i(x, y, z)) % dims;
                let t = ns_table_cell(q, pair.grid.xyz, pair.table.xyz);
                if (t == NONE) { continue; }
                let start = pair_cell_start[t];
                let count = pair_cell_count[t];
                for (var n = 0u; n < count; n++) {
                    let j = pair_cell_items[start + n];
                    if (j == i || pair_excluded(me.excl_first, me.excl_count, j)) { continue; }
                    let other = pair_particles[j];
                    let e = pair_table[a.species * PAIR_SPECIES_LIMIT + u32(other.pos.w)];
                    if (e.ids.x == 0u) { continue; }
                    let r = pair_min_image(me.pos.xyz - other.pos.xyz);
                    let d2 = dot(r, r);
                    if (d2 >= e.reach.z || d2 <= 0.0) { continue; }
                    let b = PairSide(u32(other.pos.w), other.vel.w, other.aux.z, other.aux.x);
                    var result = pair_builtin(e, a, b, r, d2);
                    if ((e.ids.x & PAIR_KIND_CUSTOM) != 0u && d2 < e.reach.y) {
                        let custom = pair_force_custom(e.ids.y, a, b, r);
                        result.force += custom.force;
                        result.energy += custom.energy;
                        result.heat += custom.heat;
                    }
                    force += result.force;
                    // Metade da energia do par em cada lado.
                    energy += 0.5 * result.energy;
                    heat += result.heat;
                }
            }
        }
    }
    // As forças das ligações do passo (somadas pelos programas das ligações) e a energia delas.
    let bonded = pair_take(i);
    pair_particles[i].acc = vec4f((force + bonded.xyz) / a.mass, energy + bonded.w);
    pair_particles[i].aux.y = heat;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_bin_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = pair_index(gid3, nwg);
    // As medidas da soma por árvore do quadro recomeçam.
    if (i == 0u) {
        atomicStore(&pair_stats[PAIR_STAT_TREE_CUT], 0u);
        atomicStore(&pair_stats[PAIR_STAT_TREE_VISITED], 0u);
    }
    if (i >= pair.grid.w) { return; }
    pair_origin[i] = pair_particles[i].pos;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_prime_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = pair_index(gid3, nwg);
    if (!pair_present(i)) { return; }
    pair_accumulate(i);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_move_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = pair_index(gid3, nwg);
    if (!pair_present(i)) { return; }
    pair_kick(i);
    let dt = pair.box_size.w;
    let p = pair_particles[i];
    var v = p.vel.xyz;
    var x = p.pos.xyz + 0.5 * dt * v;
    if (pair.flags.y != 0u) { v = pair_thermostat(v, p.vel.w, i, atomicLoad(&pair_stats[PAIR_STAT_STEPS])); }
    let moved = pair_bound(x + 0.5 * dt * v, v);
    pair_particles[i].pos = vec4f(moved.pos, p.pos.w);
    pair_particles[i].vel = vec4f(moved.vel, p.vel.w);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_forces_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = pair_index(gid3, nwg);
    // O passo contado uma vez (o sorteio do termostato do passo seguinte é outro).
    if (i == 0u) { atomicAdd(&pair_stats[PAIR_STAT_STEPS], 1u); }
    if (!pair_present(i)) { return; }
    pair_accumulate(i);
    pair_kick(i);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_check_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = pair_index(gid3, nwg);
    if (i == 0u) { atomicStore(&pair_stats[PAIR_STAT_MOVED], 0u); }
    if (!pair_present(i)) { return; }
    let d = pair_min_image(pair_particles[i].pos.xyz - pair_origin[i].xyz);
    // Os f32 não negativos ordenam como os inteiros dos mesmos bits.
    atomicMax(&pair_stats[PAIR_STAT_MOVED], bitcast<u32>(dot(d, d)));
}
