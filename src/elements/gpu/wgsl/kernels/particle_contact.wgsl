// O contato entre partículas de solvers diferentes (P7): o fluido e o corpo mole, o MPM e o SPH/PBF. Cada solver
// avança as suas partículas sozinho; depois deles, este estágio junta as partículas de todos numa lista comum
// (`contact_proxies`: o centro e o raio; `contact_state`: a velocidade e o inverso da massa), monta uma grade sobre ela e
// resolve os pares de solvers diferentes que se sobrepõem — cada partícula sai da sobreposição e perde a velocidade
// de aproximação na proporção do inverso da massa dela (o par conserva o momento) —, e devolve o resultado a cada pool.
// O lado de cada par é o do começo do quadro: a partícula que passou do centro da outra volta para o lado de que veio.
// E a pressão (C10): os pares a até dois espaçamentos trocam a força de pressão simétrica do SPH entre materiais, pela densidade
// de número (Solenthaler e Pajarola 2008), −(pᵢ/δᵢ² + pⱼ/δⱼ²)∇W, cada partícula com a pressão do solver dela (o termo
// em `contact_pressure`) — a do fluido em volta empurra quem está nele pelo gradiente dela (o empuxo), e o par conserva o
// momento. Sem ela, o contato só desfazia a sobreposição: o fluido de um solver escorria em volta das partículas do
// outro, e o leve afundava nele. Só entre dois fluidos (o termo do sólido é −1): o núcleo alcança dois espaçamentos, e o
// sólido sobre a superfície livre sentiria a pressão do fundo pelo vazio entre eles.
// Com os solvers no grupo de subpassos (spec 045, T051b), uma rodada roda depois de cada rodada dos subpassos deles: a
// tensão de um pano age enquanto o fluido o empurra. Sem o grupo, as rodadas rodam depois dos solvers, no fim do quadro.
// Requer também `contact_round` (a rodada, por offset dinâmico).
// As passadas: juntar (por pool, `particle_contact_pool.wgsl`), montar a grade sobre a lista comum, resolver (a lista
// inteira, aqui), devolver (por pool).
// A grade é a grade de pontos do motor (`SpatialHashGrid`, por espalhamento, com a ordem por índice dentro do balde —
// spec 046, R5): `contact_cell_start[balde]` e `contact_cell_count[balde]` dão a faixa do balde em
// `contact_cell_items`. Os pares de cada partícula são somados sempre na mesma ordem: o resultado é determinístico.
// As faces dos corpos moles ficam com o passe delas (C11; `particle_contact_faces.wgsl`).
// O pano permeável (C21; a permeância do material dele): o contato segura o fluido como o impermeável, e ele vaza na
// velocidade de Darcy, k p — a partícula encostada passa ao outro lado com a probabilidade (k p / s) dt por rodada.
// E os personagens (C16): a cápsula de cada `CharacterController` (o eixo vertical de meia altura e o raio), na
// posição do estado dele trazida à âncora do domínio — a partícula sai dela pela normal e perde a velocidade de
// aproximação relativa à do personagem, inteira (ele não é empurrado: a cápsula anda pelo que a aplicação manda).
// Requer: structs ParticleContactRanges, ParticleContactRound, CharacterInput, CharacterState; spatial_hash;
// sph_kernels; pool_live; position_block; time; `contact_kind_of` (`particle_contact_kinds.wgsl`);
// `contact_character_*`.

// Personagens percorridos por partícula, no máximo.
const CONTACT_CHARACTERS: u32 = 64u;

// Partículas percorridas por balde, no máximo (um balde tem as de várias células; acima disso o contato é ignorado).
const CONTACT_BUCKET_WALK: u32 = 256u;


fn contact_linear(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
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
    let qi = contact_pressure[i].x;
    let kind = contact_kind_of(i);
    let home = sh_cell(pi.xyz, contact_ranges.cell_size);
    // O núcleo da pressão: a spline cúbica de comprimento do espaçamento do fluido (o suporte, dois, cabe na célula).
    let h = contact_ranges.pressure_h;
    var force = vec3f(0.0);
    // O vazamento pelo pano permeável (C21): a maior taxa dos nós encostados, a direção e a distância até o outro lado.
    var leak_rate = 0.0;
    var leak_dir = vec3f(0.0);
    var leak_depth = 0.0;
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
                    let qj = contact_pressure[j].x;
                    if (qi >= 0.0 && qj >= 0.0) { force -= (qi + qj) * grad_W_cubic(d, dist, h); }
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
                    let vn = dot(vi - contact_state[j].xyz, n);
                    // O pano permeável (C21): o contato segura o fluido como o impermeável, e ele vaza pelo pano na
                    // velocidade de Darcy, k p — a partícula encostada passa ao outro lado com a probabilidade
                    // (k p / s) dt por rodada (s o diâmetro dela: a vazão média por área é k p). O sorteio é depois dos
                    // pares (`contact_leak_chance`).
                    let through = contact_permeable(contact_pressure[i], contact_pressure[j]);
                    // Só a partícula de fluido vaza (o nó do pano fica).
                    if (through > 0.0 && contact_pressure[i].y > 0.0) {
                        leak_rate = max(leak_rate, through / (2.0 * pi.w));
                        leak_dir += n;
                        leak_depth = max(leak_depth, dot(d, n) + pi.w + pj.w);
                    }
                    dx += share * overlap * n;
                    if (vn < 0.0) { dv -= share * vn * n; }
                    pairs += 1.0;
                }
            }
        }
    }
    // O vazamento (C21): sorteada (a taxa vezes a parte do quadro desta rodada), a partícula passa ao outro lado do
    // pano, à distância de contato, sem mudar a velocidade — o contato desta rodada não a segura.
    if (leak_rate > 0.0 && dot(leak_dir, leak_dir) > 1e-12
        && contact_leak_chance(i, pi.xyz) < leak_rate * frame_dt / f32(max(contact_round.slots, 1u))) {
        dx = -normalize(leak_dir) * leak_depth;
        dv = vec3f(0.0);
        pairs = 1.0;
    }
    // As cápsulas dos personagens (C16).
    for (var c = 0u; c < min(contact_ranges.characters, CONTACT_CHARACTERS); c++) {
        if (!pool_live(contact_character_live[c >> 5u], c)) { continue; }
        let body = contact_character_states[c];
        let shape = contact_character_inputs[c].shape;
        let center = relative_point(body.block.xyz, body.pos.xyz, contact_ranges.anchor.xyz, vec3f(0.0));
        let bottom = center - vec3f(0.0, shape.y, 0.0);
        let t = clamp((pi.y - bottom.y) / max(2.0 * shape.y, 1e-6), 0.0, 1.0);
        let d = pi.xyz - (bottom + vec3f(0.0, 2.0 * shape.y * t, 0.0));
        let dist = length(d);
        let reach = shape.x + pi.w;
        if (dist >= reach) { continue; }
        let n = select(vec3f(1.0, 0.0, 0.0), d / dist, dist > 1e-6);
        dx += (reach - dist) * n;
        let vn = dot(vi - body.vel.xyz, n);
        if (vn < 0.0) { dv -= vn * n; }
        pairs += 1.0;
    }
    // A força de pressão no tempo da rodada (o quadro dividido entre as rodadas).
    let push = force * wi * frame_dt / f32(max(contact_round.slots, 1u));
    if (pairs == 0.0 && all(push == vec3f(0.0))) { return; }
    let n = max(pairs, 1.0);
    contact_deltas[2u * i] = vec4f(dx / n, 1.0);
    contact_deltas[2u * i + 1u] = vec4f(dv / n + push, 0.0);
}
