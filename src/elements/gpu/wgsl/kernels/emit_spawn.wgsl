// Criação de partículas de uma fonte num passo (spec 009; spec 047, T007): cada invocação cria uma partícula no anel do
// sistema alvo — o slot (cabeça + k) mod capacidade da faixa dele, o índice global emitted + k — pela função `emit_fn`
// (pronta: a forma da fonte). O anel cheio nunca sobrescreve em silêncio: com a política `'oldest'` a viva do slot é
// substituída e contada (`replaced`); com `'wait'` a nova não nasce e é contada (`unborn`). Partícula com valor não
// finito não nasce (o slot fica morto). A cabeça avança depois do passe (`emit_advance_main`), por quem leu a mesma.
// Requer: structs EmitterParams, EffectParticle, ParticleRing, ParticleSourceRecord, ParticleLife; emit_point_types;
// emit_fn (ponto, com o carregador do registro da função: `emit_params.record_slot` no pool da forma dela); finite;
// emit_clock; emit_frame; particle_io (os atributos do layout do sistema alvo); PARTICLE_ALIVE; recursos `emit_params`, `effect_particles`, `particle_life`, `particle_rings`,
// `particle_sources`, `particle_events`; NONE.
// A fonte de evento (spec 047, T025) cria `per_event` partículas em cada evento de colisão do passo anterior do sistema
// de origem (a outra metade do pool dos eventos dele), no ponto do impacto.
// A função devolve a partícula no espaço do objeto da fonte; ela nasce no mundo pela matriz da entidade, no bloco dela
// (spec 044, `emit_frame.wgsl`).

/** Os eventos do passo anterior do sistema de origem de uma fonte de evento (spec 047, T025): a metade e quantos. */
fn emit_events_half() -> u32 {
    return (emit_global_step() + 1u) & 1u;
}

fn emit_events_prev() -> u32 {
    let ring = emit_params.event_ring;
    var n = atomicLoad(&particle_rings[ring].event_count0);
    if (emit_events_half() == 1u) { n = atomicLoad(&particle_rings[ring].event_count1); }
    return min(n, particle_rings[ring].event_capacity);
}

/** Partículas a criar neste passo: pelo relógio, ou pelos eventos do passo anterior (as fontes de evento). */
fn emit_count() -> u32 {
    if (emit_params.event_ring == NONE) { return emit_spawn_count(); }
    return min(emit_events_prev() * emit_params.per_event, emit_params.capacity);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_spawn_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // Quantas nascem neste passo e o índice global delas: pelo relógio da cena (`emit_clock.wgsl`).
    if (k >= emit_count()) { return; }
    let ring = particle_sources[emit_params.source_slot].ring;
    let capacity = particle_rings[ring].capacity;
    let slot = particle_rings[ring].first + (particle_rings[ring].head + k) % capacity;
    if ((particle_life[slot].flags & PARTICLE_ALIVE) != 0u) {
        if (particle_rings[ring].policy == PARTICLE_RING_WAIT) {
            atomicAdd(&particle_rings[ring].unborn, 1u);
            return;
        }
        atomicAdd(&particle_rings[ring].replaced, 1u);
    }
    let event = emit_params.event_ring != NONE;
    // O índice global: o da fonte pelo relógio; nas de evento, o do anel do alvo (os pedidos chegam em ordem atômica).
    let i = select(emit_emitted(), particle_rings[ring].emitted, event) + k;
    let data = emit_fn_params(emit_params.record_slot);
    // Os atributos que a função dá (spec 047, T020): zerados antes dela.
    emitted_attributes = ParticleAttributes();
    let p = emit_fn(i, emit_time(), emit_params.seed, data);
    let ok = finite4(vec4f(p.position, p.life)) && finite4(vec4f(p.velocity, 0.0))
        && finite4(p.color) && p.life > 0.0;
    var q: EffectParticle;
    if (event) {
        // No ponto do impacto (no mundo), com a fração da velocidade de quem tocou mais a que a função deu.
        let origin = emit_params.event_ring;
        let capacity_e = particle_rings[origin].event_capacity;
        let ev = particle_events[particle_rings[origin].events_first + emit_events_half() * capacity_e
            + k / emit_params.per_event];
        q.pos = vec4f(ev.pos.xyz + p.position, 1.0);
        q.vel = vec4f(ev.vel.xyz * emit_params.event_inherit + p.velocity, 0.0);
        q.block = vec4i(ev.block.xyz, i32(ring));
    } else {
        let f = emit_frame();
        q.pos = vec4f((f.world * vec4f(p.position, 1.0)).xyz, 1.0);
        q.vel = vec4f((f.world * vec4f(p.velocity, 0.0)).xyz, 0.0);
        q.block = vec4i(f.block, i32(ring));
    }
    q.color = p.color;
    effect_particles[slot] = q;
    particle_life[slot] = ParticleLife(0.0, select(0.0, p.life, ok), i, select(0u, PARTICLE_ALIVE, ok));
    // Os atributos do autor (spec 047, T018, T020): os que a função deu, com a cor dela.
    particle_attributes_born(slot, p.color);
}

/** A cabeça do anel depois dos nascimentos do passo (uma invocação; a mesma contagem do passe de criação). */
@compute @workgroup_size(1)
fn emit_advance_main() {
    let n = emit_count();
    let ring = particle_sources[emit_params.source_slot].ring;
    particle_rings[ring].head = (particle_rings[ring].head + n) % particle_rings[ring].capacity;
    particle_rings[ring].emitted += n;
}

/**
 * O subemissor (spec 047, T024): cada partícula viva da faixa de origem faz nascer, neste passo, as que o relógio dela
 * pede — a taxa por passo `shape_s.x`, com a fase sorteada pela semente dela (a mesma contagem em qualquer taxa de
 * quadros) — no anel do sistema alvo, pelo contador de passagem dele (`emit_handoff_main` soma depois à cabeça) e pela
 * política dele; da posição dela, com a fração `shape_a.x` da velocidade dela mais o espalhamento `shape_s.y`.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_sub_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= emit_params.src_count) { return; }
    let s = emit_params.src_first + k;
    if (!particle_alive(s)) { return; }
    let per_step = emit_params.shape_s.x;
    let phase = random_unit(hash3(vec3u(particle_life[s].seed, emit_params.seed, 7u)));
    let g = f32(emit_global_step());
    let n = u32(floor((g + 1.0) * per_step + phase) - floor(g * per_step + phase));
    if (n == 0u) { return; }
    let ring = particle_sources[emit_params.source_slot].ring;
    let src = effect_particles[s];
    let capacity = particle_rings[ring].capacity;
    for (var j = 0u; j < n; j++) {
        let m = atomicAdd(&particle_rings[ring].handoff, 1u);
        let slot = particle_rings[ring].first + (particle_rings[ring].head + m) % capacity;
        if (particle_alive(slot)) {
            if (particle_rings[ring].policy == PARTICLE_RING_WAIT) {
                atomicAdd(&particle_rings[ring].unborn, 1u);
                continue;
            }
            atomicAdd(&particle_rings[ring].replaced, 1u);
        }
        let idx = emit_global_step() * 65536u + k * 8u + j;
        let dir = sample_sphere(vec2f(emit_rand(idx, emit_params.seed, 0u), emit_rand(idx, emit_params.seed, 1u))).xzy;
        var q: EffectParticle;
        q.pos = src.pos;
        q.vel = vec4f(src.vel.xyz * emit_params.shape_a.x + dir * emit_params.shape_s.y, 0.0);
        q.color = src.color;
        q.block = vec4i(src.block.xyz, i32(ring));
        effect_particles[slot] = q;
        particle_life[slot] = ParticleLife(0.0, emit_params.lifetime, idx, PARTICLE_ALIVE);
        emitted_attributes = ParticleAttributes();
        particle_attributes_born(slot, src.color);
    }
}
