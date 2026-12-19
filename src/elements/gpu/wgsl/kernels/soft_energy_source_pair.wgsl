// Fonte da energia das partículas que interagem aos pares (ponto `soft_energy_source`; spec 047, T081): no bloco
// `chunk`, a fatia estriada das partículas — a cinética ½·m·|v|² (a massa da espécie, guardada na partícula) e a
// energia potencial dos pares (a parte de cada partícula, que o passo de forças grava). Sem a gravidade: o domínio dos
// pares não a sente. A temperatura do sistema sai da cinética: T = 2·K / (3·N·k_B).
// Requer: WORKGROUP_SIZE, SOFT_ENERGY_CHUNK, soft_pair_particles.

fn soft_energy_source_terms(r: SoftBodyRange, chunk: u32, lane: u32) -> SoftEnergyTerms {
    var kinetic = 0.0;
    var pairs = 0.0;
    let end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < end; k += WORKGROUP_SIZE) {
        let p = soft_pair_particles[r.first + k];
        kinetic += 0.5 * p.vel.w * dot(p.vel.xyz, p.vel.xyz);
        pairs += p.acc.w;
    }
    return SoftEnergyTerms(vec4f(kinetic, 0.0, pairs, 0.0), 0.0);
}
