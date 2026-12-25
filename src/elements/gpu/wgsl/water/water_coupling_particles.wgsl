// As partículas da água acionada (spec 050, US4). Requer: BLOCK_SIZE, PARTICLE_ALIVE; coupling, coupling_particles,
// coupling_life.

// A posição no mundo da partícula `i` do pool (a âncora do domínio mais a parte local).
fn coupling_world(i: u32) -> vec3f {
    return vec3f(coupling.anchor.xyz) * BLOCK_SIZE + coupling_particles[i].pos.xyz;
}

fn coupling_alive(i: u32) -> bool {
    return (coupling_life[i].flags & PARTICLE_ALIVE) != 0u;
}
