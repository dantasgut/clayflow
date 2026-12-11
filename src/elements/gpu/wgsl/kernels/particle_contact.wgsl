// O contato entre partículas de solvers diferentes (P7): o fluido e o corpo mole, o MPM e o SPH/PBF. Cada solver
// avança as suas partículas sozinho; depois deles, este estágio junta as partículas de todos numa lista comum
// (`contact_proxies`: o centro e o raio; `contact_state`: a velocidade e o inverso da massa), monta uma grade sobre ela e
// resolve os pares de solvers diferentes que se sobrepõem — cada partícula sai da sobreposição e perde a velocidade
// de aproximação na proporção do inverso da massa dela (o par conserva o momento) —, e devolve o resultado a cada pool.
// As passadas: juntar (por pool), pôr na grade e resolver (a lista inteira), devolver (por pool).
// A grade é uma tabela de baldes por célula com lista encadeada: `contact_heads[balde]` guarda a última partícula posta
// (mais um; 0 = vazio) e `contact_next[i]` a anterior — montada numa passada só, sem ordenar. A ordem dentro do balde
// depende das threads, e a soma dos pares também (a diferença fica no último bit).
// Requer: structs ParticleContactKind, ParticleContactRanges; spatial_hash; pool_live; time.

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
    let inv_mass = select(contact_kind.inv_mass, contact_pool[w + 3u], contact_kind.inv_mass < 0.0);
    var radius = contact_kind.radius;
    if (contact_kind.radius_at != NONE) { radius = contact_pool[w + contact_kind.radius_at]; }
    contact_proxies[o] = vec4f(p, radius);
    contact_state[o] = vec4f(contact_pool[v], contact_pool[v + 1u], contact_pool[v + 2u], inv_mass);
}

// Pôr na grade: a partícula `i` entra na frente da lista do balde da célula dela.
@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_contact_insert_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = contact_linear(gid3, nwg);
    if (i >= contact_ranges.total) { return; }
    let p = contact_proxies[i];
    if (p.w < 0.0) { return; }
    let bucket = sh_hash(sh_cell(p.xyz, contact_ranges.cell_size), contact_ranges.table_mask);
    contact_next[i] = atomicExchange(&contact_heads[bucket], i + 1u);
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
    var dx = vec3f(0.0);
    var dv = vec3f(0.0);
    var pairs = 0.0;
    for (var z = -1; z <= 1; z++) {
        for (var y = -1; y <= 1; y++) {
            for (var x = -1; x <= 1; x++) {
                let cell = home + vec3i(x, y, z);
                var link = atomicLoad(&contact_heads[sh_hash(cell, contact_ranges.table_mask)]);
                for (var k = 0u; k < CONTACT_BUCKET_WALK && link != 0u; k++) {
                    let j = link - 1u;
                    link = contact_next[j];
                    if (j == i) { continue; }
                    let pj = contact_proxies[j];
                    // O balde é de várias células: só as partículas da célula consultada.
                    if (pj.w < 0.0 || any(sh_cell(pj.xyz, contact_ranges.cell_size) != cell)) { continue; }
                    if (contact_kind_of(j) == kind) { continue; }
                    let d = pi.xyz - pj.xyz;
                    let dist = length(d);
                    let overlap = pi.w + pj.w - dist;
                    if (overlap <= 0.0) { continue; }
                    let n = select(vec3f(0.0, 1.0, 0.0), d / dist, dist > 1e-6);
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

// Esvaziar a grade, entre as rodadas do contato.
@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_contact_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let b = contact_linear(gid3, nwg);
    if (b > contact_ranges.table_mask) { return; }
    atomicStore(&contact_heads[b], 0u);
}

// Devolver: a correção da partícula `i` do pool, na posição e na velocidade dela. No solver de grade (MPM,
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
    // A saída da sobreposição entra também como velocidade (Δx no tempo do quadro): a partícula que só mudasse de lugar
    // guardaria a velocidade com que entrou e afundaria aos poucos sob uma carga parada.
    let frame_dt = max(f32(max(time.steps, 1u)) * time.stepDt, 1e-6);
    var push = dv;
    if (contact_kind.by_velocity != 0u) {
        // A posição não mudou entre as rodadas: cada uma vê a mesma sobreposição e leva a sua parte dela.
        push += delta.xyz / (frame_dt * f32(contact_ranges.rounds));
    } else {
        push += delta.xyz / frame_dt;
        contact_pool[w] += delta.x;
        contact_pool[w + 1u] += delta.y;
        contact_pool[w + 2u] += delta.z;
    }
    contact_pool[v] += push.x;
    contact_pool[v + 1u] += push.y;
    contact_pool[v + 2u] += push.z;
}
