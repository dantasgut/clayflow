// O contato entre partículas de solvers diferentes (P7): o fluido e o corpo mole, o MPM e o SPH/PBF. Cada solver
// avança as suas partículas sozinho; depois deles, este estágio junta as partículas de todos numa lista comum
// (`contact_proxies`: o centro e o raio; `contact_state`: a velocidade e o inverso da massa), monta uma grade sobre ela e
// resolve os pares de solvers diferentes que se sobrepõem — cada partícula sai da sobreposição e perde a velocidade
// de aproximação na proporção do inverso da massa dela (o par conserva o momento) —, e devolve o resultado a cada pool.
// O lado de cada par é o do começo do quadro: a partícula que passou do centro da outra volta para o lado de que veio.
// Com os solvers no grupo de subpassos (spec 045, T051b), uma rodada roda depois de cada rodada dos subpassos deles: a
// tensão de um pano age enquanto o fluido o empurra. Sem o grupo, as rodadas rodam depois dos solvers, no fim do quadro.
// Requer também `contact_round` (a rodada, por offset dinâmico).
// As passadas: juntar (por pool), montar a grade sobre a lista comum, resolver (a lista inteira), devolver (por pool).
// A grade é a grade de pontos do motor (`SpatialHashGrid`, por espalhamento, com a ordem por índice dentro do balde —
// spec 046, R5): `contact_cell_start[balde]` e `contact_cell_count[balde]` dão a faixa do balde em
// `contact_cell_items`. Os pares de cada partícula são somados sempre na mesma ordem: o resultado é determinístico.
// Requer: structs ParticleContactKind, ParticleContactRanges, FluidMaterialRow; spatial_hash; pool_live; time;
// `fluid_materials` (a tabela por corpo dos pools de fluido).

// Partículas percorridas por balde, no máximo (um balde tem as de várias células; acima disso o contato é ignorado).
const CONTACT_BUCKET_WALK: u32 = 256u;
// As partículas retiradas do fluido ficam abaixo disto (`FLUID_RETIRED_Y`): fora do contato.
const CONTACT_RETIRED_Y: f32 = -1.0e6;
// Pools que entram no contato, no máximo (os inícios de cada um em `contact_ranges`).
const CONTACT_KINDS: u32 = 8u;

fn contact_linear(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

// Juntar: a partícula `i` do pool vai para a lista comum em `base + i`. O pool é lido em palavras (`stride` por
// partícula; a posição nas três primeiras; a velocidade em `vel`; o inverso da massa em `pos.w` quando `inv_mass` < 0).
@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_contact_gather_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = contact_linear(gid3, nwg);
    if (i >= contact_kind.count) { return; }
    let o = contact_kind.base + i;
    let w = i * contact_kind.stride;
    let p = vec3f(contact_pool[w], contact_pool[w + 1u], contact_pool[w + 2u]);
    if (!pool_live(contact_live[i >> 5u], i) || p.y < CONTACT_RETIRED_Y || !all(p == p)) {
        contact_proxies[o] = vec4f(0.0, 0.0, 0.0, -1.0);
        contact_state[o] = vec4f(0.0);
        return;
    }
    let v = w + contact_kind.vel;
    // O inverso da massa: o que a partícula guarda (corpo mole), ou o do material do corpo dela (spec 045: a tabela
    // por corpo, pelo registro que a partícula guarda no bloco).
    var inv_mass = contact_pool[w + 3u];
    if (contact_kind.inv_mass >= 0.0) {
        inv_mass = fluid_materials[bitcast<u32>(contact_pool[w + contact_kind.body_at])].inv_mass;
    }
    var radius = contact_kind.radius;
    if (contact_kind.radius_at != NONE) { radius = contact_pool[w + contact_kind.radius_at]; }
    contact_proxies[o] = vec4f(p, radius);
    contact_state[o] = vec4f(contact_pool[v], contact_pool[v + 1u], contact_pool[v + 2u], inv_mass);
}

// O pool da partícula `i` da lista comum: quantos inícios de pool ficam antes dela.
fn contact_kind_of(i: u32) -> u32 {
    var kind = 0u;
    for (var k = 1u; k < CONTACT_KINDS; k++) {
        if (i >= contact_ranges.base[k / 4u][k % 4u]) { kind = k; }
    }
    return kind;
}

// Resolver: a correção de posição e de velocidade da partícula `i` contra as vizinhas de outros pools (a média dos
// pares, como no solver de restrições por posição).
@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_contact_solve_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = contact_linear(gid3, nwg);
    if (i >= contact_ranges.total) { return; }
    contact_deltas[2u * i] = vec4f(0.0);
    contact_deltas[2u * i + 1u] = vec4f(0.0);
    let pi = contact_proxies[i];
    let wi = contact_state[i].w;
    if (pi.w < 0.0 || wi <= 0.0) { return; }
    let vi = contact_state[i].xyz;
    let kind = contact_kind_of(i);
    let home = sh_cell(pi.xyz, contact_ranges.cell_size);
    // O tempo em que o par se moveu desde a rodada anterior: um subpasso, quando os solvers avançam entre as rodadas;
    // o quadro, quando as rodadas rodam depois deles.
    let frame_dt = max(f32(max(time.steps, 1u)) * time.stepDt, 1e-6);
    let moved_dt = select(frame_dt, frame_dt / f32(max(contact_round.slots, 1u)), contact_round.interleaved != 0u);
    var dx = vec3f(0.0);
    var dv = vec3f(0.0);
    var pairs = 0.0;
    for (var z = -1; z <= 1; z++) {
        for (var y = -1; y <= 1; y++) {
            for (var x = -1; x <= 1; x++) {
                let cell = home + vec3i(x, y, z);
                let bucket = sh_hash(cell, contact_ranges.table_mask);
                let start = contact_cell_start[bucket];
                let count = min(contact_cell_count[bucket], CONTACT_BUCKET_WALK);
                for (var k = 0u; k < count; k++) {
                    let j = contact_cell_items[start + k];
                    if (j == i) { continue; }
                    let pj = contact_proxies[j];
                    // O balde é de várias células: só as partículas da célula consultada.
                    if (pj.w < 0.0 || any(sh_cell(pj.xyz, contact_ranges.cell_size) != cell)) { continue; }
                    if (contact_kind_of(j) == kind) { continue; }
                    let d = pi.xyz - pj.xyz;
                    let dist = length(d);
                    if (dist >= pi.w + pj.w) { continue; }
                    // O lado do par é o do começo do movimento (a posição de cada uma menos a velocidade dela no tempo
                    // em que se moveu), como no autocontato do tecido: a partícula que passou do centro da outra volta
                    // para o lado de que veio — o contato não a empurra pelo outro lado.
                    let before = d - (vi - contact_state[j].xyz) * moved_dt;
                    let gap = length(before);
                    var n = select(vec3f(0.0, 1.0, 0.0), d / dist, dist > 1e-6);
                    if (gap > 1e-6) { n = before / gap; }
                    let overlap = pi.w + pj.w - dot(d, n);
                    if (overlap <= 0.0) { continue; }
                    let share = wi / (wi + contact_state[j].w);
                    dx += share * overlap * n;
                    let vn = dot(vi - contact_state[j].xyz, n);
                    if (vn < 0.0) { dv -= share * vn * n; }
                    pairs += 1.0;
                }
            }
        }
    }
    if (pairs == 0.0) { return; }
    contact_deltas[2u * i] = vec4f(dx / pairs, 1.0);
    contact_deltas[2u * i + 1u] = vec4f(dv / pairs, 0.0);
}

// Devolver: a correção da partícula `i` do pool — a posição sai da sobreposição e a velocidade perde a aproximação. No
// solver de grade (MPM,
// `by_velocity`) o volume do material é o do campo de velocidade da grade, não o das posições: a partícula movida de
// lugar não encontraria resistência — a correção de posição entra como velocidade (Δx no tempo do quadro), que a grade
// vê e a pressão do material responde.
@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_contact_scatter_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = contact_linear(gid3, nwg);
    if (i >= contact_kind.count) { return; }
    let o = contact_kind.base + i;
    let delta = contact_deltas[2u * o];
    if (delta.w == 0.0) { return; }
    let dv = contact_deltas[2u * o + 1u].xyz;
    let w = i * contact_kind.stride;
    let v = w + contact_kind.vel;
    // Nos solvers por partícula a saída da sobreposição muda só a posição; a velocidade perde a aproximação (`dv`). Se a
    // correção de posição também virasse velocidade, a partícula leve (o nó do pano) empurrada para fora de um fluido
    // pesado sairia lançada a cada quadro, e o pano pularia sob a carga (spec 045, T051).
    let frame_dt = max(f32(max(time.steps, 1u)) * time.stepDt, 1e-6);
    var push = dv;
    if (contact_kind.by_velocity != 0u) {
        let slots = f32(max(contact_round.slots, 1u));
        if (contact_round.interleaved != 0u) {
            // A grade anda entre as rodadas: a sobreposição sai no próximo subpasso.
            push += delta.xyz * slots / frame_dt;
        } else {
            // A posição não mudou entre as rodadas: cada uma vê a mesma sobreposição e leva a sua parte dela.
            push += delta.xyz / (frame_dt * slots);
        }
    } else {
        contact_pool[w] += delta.x;
        contact_pool[w + 1u] += delta.y;
        contact_pool[w + 2u] += delta.z;
    }
    contact_pool[v] += push.x;
    contact_pool[v + 1u] += push.y;
    contact_pool[v + 2u] += push.z;
}
