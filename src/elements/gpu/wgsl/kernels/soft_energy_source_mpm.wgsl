// Fonte da energia de um corpo mole do MPM (ponto `soft_energy_source`, spec 037): no bloco `chunk`, a fatia estriada
// das partículas, ½·m·|v|², −m·g·x e a elástica V₀·ψ(F) pela lei do material do corpo (`mpm_elastic_energy`, o modelo
// do P2G: Neo-Hookean na elástica, Hencky em von Mises e Drucker-Prager, corotacional endurecido na neve), com a massa e
// μ, λ do material do corpo da partícula (`mpm_materials`, a tabela por corpo) e o volume de repouso
// (`soft_energy_params.material.y`). A energia dissipada pela plasticidade (spec 045, T083) é V₀ vezes a acumulada por
// volume de repouso em `F_col2.w` (escrita pelo retorno do G2P).
// Requer: WORKGROUP_SIZE, SOFT_ENERGY_CHUNK, mpm_material, soft_energy_params, soft_mpm_particles, mpm_materials.

fn soft_energy_source_terms(r: SoftBodyRange, chunk: u32, lane: u32) -> SoftEnergyTerms {
    // O volume de repouso (s³) é o mesmo em todo material; a massa e μ, λ são do material do corpo (spec 045).
    let volume = soft_energy_params.material.y;
    var kinetic = 0.0;
    var potential = 0.0;
    var elastic = 0.0;
    var plastic = 0.0;
    let end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < end; k += WORKGROUP_SIZE) {
        let p = soft_mpm_particles[r.first + k];
        let row = mpm_materials[u32(p.block.w)];
        let m = row.mass;
        let point = soft_energy_point(m, p.vel.xyz, p.pos.xyz, soft_energy_params.gravity.xyz);
        kinetic += point.x;
        potential += point.y;
        let f = mat3x3f(p.F_col0.xyz, p.F_col1.xyz, p.F_col2.xyz);
        elastic += volume * mpm_elastic_energy(f, row.law, row.mu, row.lambda, row.plastic_c, p.F_col1.w);
        plastic += volume * p.F_col2.w;
    }
    return SoftEnergyTerms(vec4f(kinetic, potential, elastic, 0.0), plastic);
}
