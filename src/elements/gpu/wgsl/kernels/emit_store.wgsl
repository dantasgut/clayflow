// O miolo comum do nascer das partículas de efeito (spec 047, T007, T023): o slot do anel para a k-ésima partícula do
// passo, pela política do anel (`'oldest'` substitui a viva e conta; `'wait'` não nasce e conta), e a gravação da
// partícula — a posição local ao bloco, a velocidade, o bloco, a cor, a vida (a de `EmittedParticle`; com valor não
// finito, ou vida ≤ 0, o slot fica morto) e os atributos que a função `emit` deu.
// Requer: structs EffectParticle, ParticleRing, ParticleLife; emit_point_types; finite; particle_io; PARTICLE_ALIVE,
// PARTICLE_RING_WAIT, NONE; recursos `effect_particles`, `particle_life`, `particle_rings`.

/** O slot do anel `ring` para a `k`-ésima partícula do passo, ou `NONE` (o anel cheio na política `'wait'`). */
fn emit_ring_slot(ring: u32, k: u32) -> u32 {
    let capacity = particle_rings[ring].capacity;
    let slot = particle_rings[ring].first + particle_rings[ring].offset + (particle_rings[ring].head + k) % capacity;
    if ((particle_life[slot].flags & PARTICLE_ALIVE) != 0u) {
        if (particle_rings[ring].policy == PARTICLE_RING_WAIT) {
            atomicAdd(&particle_rings[ring].unborn, 1u);
            return NONE;
        }
        atomicAdd(&particle_rings[ring].replaced, 1u);
    }
    return slot;
}

/**
 * O slot do anel `ring` para uma partícula que chega de outra origem no passo (a passagem de outro sistema, o
 * subemissor, a saída de um fluido): pelo contador de passagem do anel (somado à cabeça depois, `emit_handoff_main`), ou
 * `NONE` (o anel cheio na política `'wait'`). A viva substituída é contada.
 */
fn emit_handoff_slot(ring: u32) -> u32 {
    let n = atomicAdd(&particle_rings[ring].handoff, 1u);
    let slot = particle_rings[ring].first + particle_rings[ring].offset
        + (particle_rings[ring].head + n) % particle_rings[ring].capacity;
    if ((particle_life[slot].flags & PARTICLE_ALIVE) != 0u) {
        if (particle_rings[ring].policy == PARTICLE_RING_WAIT) {
            atomicAdd(&particle_rings[ring].unborn, 1u);
            return NONE;
        }
        atomicAdd(&particle_rings[ring].replaced, 1u);
    }
    return slot;
}

/** Grava no `slot` do anel `ring` a partícula de índice global `i` que a função deu (`p`), no mundo em `pos`/`vel`. */
fn emit_store(slot: u32, ring: u32, i: u32, p: EmittedParticle, pos: vec3f, vel: vec3f, block: vec3i) {
    let ok = finite4(vec4f(p.position, p.life)) && finite4(vec4f(p.velocity, 0.0))
        && finite4(p.color) && p.life > 0.0;
    var q: EffectParticle;
    q.pos = vec4f(pos, 1.0);
    q.vel = vec4f(vel, 0.0);
    q.block = vec4i(block, i32(ring));
    q.color = p.color;
    effect_particles[slot] = q;
    particle_life[slot] = ParticleLife(0.0, select(0.0, p.life, ok), i, select(0u, PARTICLE_ALIVE, ok));
    // Os atributos do autor (spec 047, T018, T020): os que a função deu, com a cor dela.
    particle_attributes_born(slot, p.color);
}
