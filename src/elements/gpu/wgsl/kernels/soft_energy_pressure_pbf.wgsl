// A energia de pressão de uma partícula do PBF: zero — a incompressibilidade é uma restrição de posição, sem equação de
// estado que guarde energia.

fn soft_energy_fluid_pressure(p: PBFParticle, row: FluidMaterialRow) -> f32 {
    return 0.0;
}
