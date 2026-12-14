// Fonte da energia de um fluido de partículas (ponto `soft_energy_source`; spec 045, T044): no bloco `chunk`, a fatia
// estriada das partículas, ½·m·|v|², −m·g·x e a energia de pressão do modelo do solver (`soft_energy_fluid_pressure`,
// do módulo do solver), com a massa e o material do corpo da partícula pela tabela por corpo (`fluid_materials`).
// Requer: WORKGROUP_SIZE, SOFT_ENERGY_CHUNK, soft_energy_params, soft_fluid_particles, fluid_materials,
// soft_energy_fluid_pressure.

fn soft_energy_source_terms(r: SoftBodyRange, chunk: u32, lane: u32) -> SoftEnergyTerms {
    var kinetic = 0.0;
    var potential = 0.0;
    var pressure = 0.0;
    let end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < end; k += WORKGROUP_SIZE) {
        let p = soft_fluid_particles[r.first + k];
        let row = fluid_materials[u32(p.block.w)];
        let m = row.mass;
        let point = soft_energy_point(m, p.vel.xyz, p.pos.xyz, soft_energy_params.gravity.xyz);
        kinetic += point.x;
        potential += point.y;
        pressure += soft_energy_fluid_pressure(p, row);
    }
    return SoftEnergyTerms(vec4f(kinetic, potential, pressure, 0.0), 0.0);
}
