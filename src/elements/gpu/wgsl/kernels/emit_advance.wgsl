// A contagem do passo de uma fonte e o avanço do anel do alvo (spec 009; spec 047, T007, T025): pelo relógio da cena,
// ou, nas fontes de evento, pelos eventos do passo anterior do sistema de origem (a outra metade do pool deles); a
// cabeça do anel avança pela contagem depois do passe de criação. Sem o pool das partículas: serve a qualquer alvo (os
// sistemas e a reserva dos fluidos).
// Requer: emit_clock; structs EmitterParams, ParticleRing, ParticleSourceRecord; NONE; recursos `emit_params`,
// `particle_rings`, `particle_sources`.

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

/** A cabeça do anel depois dos nascimentos do passo (uma invocação; a mesma contagem do passe de criação). */
@compute @workgroup_size(1)
fn emit_advance_main() {
    let n = emit_count();
    let ring = particle_sources[emit_params.source_slot].ring;
    particle_rings[ring].head = (particle_rings[ring].head + n) % particle_rings[ring].capacity;
    particle_rings[ring].emitted += n;
}
