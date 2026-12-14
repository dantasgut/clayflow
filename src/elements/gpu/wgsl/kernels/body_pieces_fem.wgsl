// As ligações de um corpo do FEM para os pedaços (spec 045, T091; `body_pieces.wgsl`): os tetraedros, na faixa do corpo
// (os campos das arestas do registro). Requer: fem_elements, pc_label, bond_break.

fn pieces_bond_count(r: SoftBodyRange) -> u32 {
    return r.edge_count;
}

fn pieces_bond_broken(r: SoftBodyRange, k: u32) -> bool {
    return bond_broken(fem_elements[r.first_edge + k].break_strain);
}

/** Liga os nós do tetraedro `k` se ele está inteiro; devolve se algum rótulo baixou. */
fn pieces_bond_link(r: SoftBodyRange, k: u32) -> bool {
    if (pieces_bond_broken(r, k)) { return false; }
    let el = fem_elements[r.first_edge + k];
    let a = pc_label_link(el.i0, el.i1);
    let b = pc_label_link(el.i0, el.i2);
    let c = pc_label_link(el.i0, el.i3);
    return a || b || c;
}
