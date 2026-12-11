// As grandezas do material de uma partícula de fluido no domínio do solver (spec 045, R2): uma linha por corpo
// (`FluidMaterialRow`: a massa da partícula ρ₀s³, a densidade de repouso, a rigidez, a viscosidade, a restituição e o
// material), calculada na CPU por evento e indexada pelo registro do corpo, que cada partícula guarda no quarto
// componente do bloco dela (`block.w`). Uma ligação e uma leitura por partícula. Com um material só na cena, todas as
// linhas têm os mesmos valores — os de antes.
// Requer: `fluid_materials` (a tabela do solver).

// A linha do corpo da partícula de bloco `block`.
fn fluid_material_index(block: vec4i) -> u32 {
    return u32(block.w);
}

// Os corpos das linhas `a` e `b` são de materiais diferentes?
fn fluid_material_differs(a: u32, b: u32) -> bool {
    return fluid_materials[a].material != fluid_materials[b].material;
}
