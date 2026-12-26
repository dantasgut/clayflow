// As partículas da água acionada (spec 050, US4). Requer: BLOCK_SIZE, PARTICLE_ALIVE, water_coupling; coupling,
// coupling_particles, coupling_life, coupling_region.

// A posição no mundo da partícula `i` do pool (a âncora do domínio mais a parte local).
fn coupling_world(i: u32) -> vec3f {
    return vec3f(coupling.anchor.xyz) * BLOCK_SIZE + coupling_particles[i].pos.xyz;
}

fn coupling_alive(i: u32) -> bool {
    return (coupling_life[i].flags & PARTICLE_ALIVE) != 0u;
}

// A célula das águas rasas da partícula `i`. Com a região viva, a célula é uma das dela: a partícula encostada na
// parede (a face de fora da célula da borda) não conta na célula vizinha, de fora.
fn coupling_particle_cell(i: u32) -> vec2i {
    let c = coupling_cell_of(coupling_world(i).xz);
    if (coupling_region.state == COUPLING_IDLE) { return c; }
    return clamp(c, coupling_region.lo, coupling_region.hi - vec2i(1));
}

// A célula da partícula `i` na caixa de antes de a região andar neste quadro (`coupling_region.shift`): a célula em que
// a contagem do quadro a pôs. Depois de `coupling_region_main`.
fn coupling_particle_cell_before(i: u32) -> vec2i {
    let c = coupling_cell_of(coupling_world(i).xz);
    if (coupling_region.state == COUPLING_IDLE) { return c; }
    return clamp(c, coupling_region.lo - coupling_region.shift,
        coupling_region.hi - coupling_region.shift - vec2i(1));
}
