// A saída de uma partícula de fluido do domínio aberto (spec 047, C33): onde e com que velocidade ela saiu (local ao
// bloco), o bloco e o passo global da saída, no pool paralelo `FluidExit` do slot dela — gravado pelo passe de retirada
// do solver antes de estacionar a partícula; lido pelas fontes de saída (`FluidExitEmitterShape`).
// Requer: struct FluidExit; recurso `fluid_exits`.

fn fluid_record_exit(i: u32, pos: vec3f, vel: vec3f, block: vec4i, step: u32) {
    fluid_exits[i] = FluidExit(vec4f(pos, 1.0), vec4f(vel, 0.0), block, step, 0u, 0u, 0u);
}
