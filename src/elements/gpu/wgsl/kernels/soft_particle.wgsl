// A partícula de um corpo mole relativa ao `Transform` da entidade (spec 044): a diferença exata a partir do bloco dela.
// Comum às normais de face e à escrita dos vértices. Requer: surface (SoftSurfaceParams), particles, position_block, NONE.

fn soft_particle(vertex: u32) -> vec3f {
    let base = (surface.first + vertex) * surface.strideVec4;
    var block = vec3i(0);
    if (surface.blockOffsetVec4 != NONE) { block = bitcast<vec4i>(particles[base + surface.blockOffsetVec4]).xyz; }
    return relative_point(block, particles[base + surface.posOffsetVec4].xyz, surface.block.xyz, surface.origin.xyz);
}
