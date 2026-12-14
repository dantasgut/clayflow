// Fonte pronta da energia dos corpos moles (ponto `soft_energy_source`, spec 037): sem partículas, sem energia — cada
// algoritmo troca pela sua (`bindPoints`).

fn soft_energy_source_terms(r: SoftBodyRange, chunk: u32, lane: u32) -> SoftEnergyTerms {
    return SoftEnergyTerms(vec4f(0.0), 0.0);
}
