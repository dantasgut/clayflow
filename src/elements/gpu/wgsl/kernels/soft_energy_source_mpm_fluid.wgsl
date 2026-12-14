// Fonte da energia do fluido do MPM (ponto `soft_energy_source`; spec 045, T044): no bloco `chunk`, a fatia estriada
// das partículas, ½·m·|v|², −m·g·x e a energia da compressão do modelo do P2G (p = K(1 − J)): V₀·K/2·(J − 1)², com a
// massa e o módulo volumétrico do material do corpo (`mpm_materials`) e o volume de repouso
// (`soft_energy_params.material.y`).
// Requer: WORKGROUP_SIZE, SOFT_ENERGY_CHUNK, linalg, soft_energy_params, soft_mpm_fluid_particles, mpm_materials.

fn soft_energy_source_terms(r: SoftBodyRange, chunk: u32, lane: u32) -> SoftEnergyTerms {
    let volume = soft_energy_params.material.y;
    var kinetic = 0.0;
    var potential = 0.0;
    var pressure = 0.0;
    let end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < end; k += WORKGROUP_SIZE) {
        let p = soft_mpm_fluid_particles[r.first + k];
        let row = mpm_materials[u32(p.block.w)];
        let point = soft_energy_point(row.mass, p.vel.xyz, p.pos.xyz, soft_energy_params.gravity.xyz);
        kinetic += point.x;
        potential += point.y;
        let j = mat3_det(mat3x3f(p.F_col0.xyz, p.F_col1.xyz, p.F_col2.xyz)) - 1.0;
        pressure += volume * 0.5 * row.bulk_modulus * j * j;
    }
    return SoftEnergyTerms(vec4f(kinetic, potential, pressure, 0.0), 0.0);
}
