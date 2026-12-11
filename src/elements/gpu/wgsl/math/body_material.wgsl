// O material mecânico de uma partícula (spec 045, R2): cada partícula guarda no quarto componente do bloco dela
// (`block.w`) o slot do registro do corpo (`BodyRecord`), e o registro guarda o slot do material (`MechanicalMaterial`,
// ou `NONE`: o material padrão da cena, que ocupa o slot `MATERIAL_DEFAULT` do pool). Dois corpos de materiais
// diferentes convivem no mesmo pool de partículas, sem ligação a mais por partícula.
// Requer: `body_records` (pool `BodyRecord`), `materials` (pool `MechanicalMaterial`), NONE.

// O slot do material padrão da cena no pool (o primeiro material inserido, na montagem da cena).
const MATERIAL_DEFAULT: u32 = 0u;

// O registro do corpo de uma partícula, pelo bloco dela.
fn body_of(block: vec4i) -> u32 {
    return u32(block.w);
}

// O slot do material do corpo `body` (o padrão, se o corpo não declara um).
fn body_material_slot(body: u32) -> u32 {
    let slot = body_records[body].material;
    return select(slot, MATERIAL_DEFAULT, slot == NONE);
}

// O material do corpo `body`.
fn material_of(body: u32) -> MechanicalMaterial {
    return materials[body_material_slot(body)];
}
