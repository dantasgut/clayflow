// Criação de partículas de uma fonte num passo (spec 009; spec 047, T007): cada invocação cria uma partícula no anel do
// sistema alvo — o slot (cabeça + k) mod capacidade da faixa dele, o índice global emitted + k — pela função `emit_fn`
// (pronta: a forma da fonte). O anel cheio nunca sobrescreve em silêncio: com a política `'oldest'` a viva do slot é
// substituída e contada (`replaced`); com `'wait'` a nova não nasce e é contada (`unborn`). Partícula com valor não
// finito não nasce (o slot fica morto). A cabeça avança depois do passe (`emit_advance_main`), por quem leu a mesma.
// Requer: structs EmitterParams, EffectParticle, ParticleRing, ParticleSourceRecord, ParticleLife; emit_point_types;
// emit_fn (ponto, com o carregador do registro da função: `emit_params.record_slot` no pool da forma dela); finite;
// emit_clock; emit_frame; particle_io (os atributos do layout do sistema alvo); PARTICLE_ALIVE; recursos `emit_params`, `effect_particles`, `particle_life`, `particle_rings`,
// `particle_sources`.
// A função devolve a partícula no espaço do objeto da fonte; ela nasce no mundo pela matriz da entidade, no bloco dela
// (spec 044, `emit_frame.wgsl`).

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_spawn_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // Quantas nascem neste passo e o índice global delas: pelo relógio da cena (`emit_clock.wgsl`).
    if (k >= emit_spawn_count()) { return; }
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
    let i = emit_emitted() + k;
    let data = emit_fn_params(emit_params.record_slot);
    // Os atributos que a função dá (spec 047, T020): zerados antes dela.
    emitted_attributes = ParticleAttributes();
    let p = emit_fn(i, emit_time(), emit_params.seed, data);
    let ok = finite4(vec4f(p.position, p.life)) && finite4(vec4f(p.velocity, 0.0))
        && finite4(p.color) && p.life > 0.0;
    let f = emit_frame();
    var q: EffectParticle;
    q.pos = vec4f((f.world * vec4f(p.position, 1.0)).xyz, 1.0);
    q.vel = vec4f((f.world * vec4f(p.velocity, 0.0)).xyz, 0.0);
    q.color = p.color;
    q.block = vec4i(f.block, i32(ring));
    effect_particles[slot] = q;
    particle_life[slot] = ParticleLife(0.0, select(0.0, p.life, ok), i, select(0u, PARTICLE_ALIVE, ok));
    // Os atributos do autor (spec 047, T018, T020): os que a função deu, com a cor dela.
    particle_attributes_born(slot, p.color);
}

/** A cabeça do anel depois dos nascimentos do passo (uma invocação; a mesma contagem do passe de criação). */
@compute @workgroup_size(1)
fn emit_advance_main() {
    let n = emit_spawn_count();
    let ring = particle_sources[emit_params.source_slot].ring;
    particle_rings[ring].head = (particle_rings[ring].head + n) % particle_rings[ring].capacity;
    particle_rings[ring].emitted += n;
}
