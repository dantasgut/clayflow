// As ligações de um corpo do XPBD para os pedaços (spec 045, T091; `body_pieces.wgsl`): as arestas, os tetraedros do
// volume e os segmentos da haste, nessa ordem, na faixa do corpo. Requer: constraints, volumes, rod_segments, pc_label, bond_break.

fn pieces_bond_count(r: SoftBodyRange) -> u32 {
    return r.edge_count + r.volume_count + r.segment_count;
}

fn pieces_bond_broken(r: SoftBodyRange, k: u32) -> bool {
    if (k < r.edge_count) { return bond_broken(constraints[r.first_edge + k].break_strain); }
    let v = k - r.edge_count;
    if (v < r.volume_count) { return bond_broken(volumes[r.first_volume + v].break_strain); }
    return bond_broken(rod_segments[r.first_segment + v - r.volume_count].break_strain);
}

/** Liga as pontas da ligação `k` se ela está inteira; devolve se algum rótulo baixou. */
fn pieces_bond_link(r: SoftBodyRange, k: u32) -> bool {
    if (pieces_bond_broken(r, k)) { return false; }
    if (k < r.edge_count) {
        let e = constraints[r.first_edge + k];
        return pc_label_link(e.i, e.j);
    }
    let v = k - r.edge_count;
    if (v < r.volume_count) {
        let t = volumes[r.first_volume + v];
        let ab = pc_label_link(t.a, t.b);
        let ac = pc_label_link(t.a, t.c);
        let ad = pc_label_link(t.a, t.d);
        return ab || ac || ad;
    }
    let s = rod_segments[r.first_segment + v - r.volume_count];
    return pc_label_link(s.i, s.j);
}
