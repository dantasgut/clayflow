// A partícula de um corpo mole no espaço do objeto da entidade (spec 044): a malha é desenhada pela matriz de mundo da
// entidade, e o vértice desfaz essa matriz — a diferença exata entre o bloco da partícula e o da entidade, e depois a
// parte linear da inversa (a transposta da matriz das normais: a rotação e a escala). Com a identidade, as posições de
// mundo de sempre. Comum às normais de face e à escrita dos vértices.
// Requer: surface (SoftSurfaceParams), particles, worlds, position_block, NONE.

fn soft_particle(vertex: u32) -> vec3f {
    let base = (surface.first + vertex) * surface.strideVec4;
    var block = vec3i(0);
    if (surface.blockOffsetVec4 != NONE) { block = bitcast<vec4i>(particles[base + surface.blockOffsetVec4]).xyz; }
    let local = particles[base + surface.posOffsetVec4].xyz;
    if (surface.transformSlot == NONE) { return relative_point(block, local, vec3i(0), vec3f(0.0)); }
    let w = worlds[surface.transformSlot];
    return transpose(w.normal) * relative_point(block, local, w.block.xyz, w.world[3].xyz);
}
