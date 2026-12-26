// Partículas secundárias de um fluido — spray, espuma e bolhas (spec 010; Ihmsen et al. 2012, "Unified Spray, Foam and
// Bubbles for Particle-Based Fluids"). Peças comuns: leitura das partículas do fluido no pool (layout pelo schema:
// passo e deslocamentos em floats) e o peso radial W(r) = 1 − r/h.
// Requer: struct `DiffuseParams`; diffuse_base; os recursos `diffuse_params` e `fluid` (array<f32>).

fn diffuse_fluid_pos(j: u32) -> vec3f {
    let o = j * diffuse_params.fluid_stride + diffuse_params.pos_offset;
    return vec3f(fluid[o], fluid[o + 1u], fluid[o + 2u]);
}

/** A partícula `j` do fluido é do corpo de origem (o registro dele em `block.w`; sem `block`, todas). */
fn diffuse_from_source(j: u32) -> bool {
    if (diffuse_params.block_offset == NONE) { return true; }
    return bitcast<u32>(fluid[j * diffuse_params.fluid_stride + diffuse_params.block_offset + 3u])
        == diffuse_params.source_record;
}

fn diffuse_fluid_vel(j: u32) -> vec3f {
    let o = j * diffuse_params.fluid_stride + diffuse_params.vel_offset;
    return vec3f(fluid[o], fluid[o + 1u], fluid[o + 2u]);
}

// Peso radial de Ihmsen: 1 − r/h dentro do raio h.
fn diffuse_weight(r: f32) -> f32 {
    return select(0.0, 1.0 - r / diffuse_params.h, r < diffuse_params.h);
}
