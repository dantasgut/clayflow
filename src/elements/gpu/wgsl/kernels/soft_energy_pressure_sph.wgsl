// A energia de pressão de uma partícula do SPH (Tait, p = B((ρ/ρ₀)^γ − 1)): a integral de p/ρ² da densidade de repouso
// à atual, m·B/ρ₀·[(x^(γ−1) − 1)/(γ − 1) + 1/x − 1], com x = ρ/ρ₀ — zero em repouso, positiva comprimida ou esticada.
// A densidade é a da partícula (`pos.w`); γ em `soft_energy_params.material.z`.

fn soft_energy_fluid_pressure(p: SPHParticle, row: FluidMaterialRow) -> f32 {
    let gamma = soft_energy_params.material.z;
    let x = max(p.pos.w / row.rest_density, 1e-3);
    return row.mass * row.stiffness / row.rest_density * ((pow(x, gamma - 1.0) - 1.0) / (gamma - 1.0) + 1.0 / x - 1.0);
}
