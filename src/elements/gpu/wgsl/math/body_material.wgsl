// O material mecânico de um corpo (spec 045, R2), pelo registro dele (`body_record.wgsl`): as propriedades em unidades
// físicas, como o autor as declarou. O solver que precisa de grandezas derivadas do material e do domínio dele (a massa
// de uma partícula, a rigidez) lê a tabela derivada dele (`fluid_material.wgsl`).
// Requer: `body_record`, `materials` (pool `MechanicalMaterial`).

// O material do corpo `body`.
fn material_of(body: u32) -> MechanicalMaterial {
    return materials[body_material_slot(body)];
}
