// Fonte da energia de um corpo FEM com tetraedros (ponto `soft_energy_source`, spec 037; P1): no bloco `chunk`, os nós e
// a fatia estriada dos tetraedros do corpo. A energia elástica é a do modelo que o solve minimiza (Neo-Hookeano estável,
// `fem_solve.wgsl`): por tetraedro, V·(μ/2·(tr FᵀF − 3) + λ/2·((det F − 1 − μ/λ)² − (μ/λ)²)) — zero no repouso (F = I).
// A energia dissipada pelo escoamento (T082) vem do estado de cada elemento. A faixa dos tetraedros vem nos campos das arestas do registro do corpo (`first_edge`, `edge_count`).
// Requer: WORKGROUP_SIZE, SOFT_ENERGY_CHUNK, soft_energy_nodes, soft_nodes, soft_elements.

fn soft_energy_source_terms(r: SoftBodyRange, chunk: u32, lane: u32) -> SoftEnergyTerms {
    var elastic = 0.0;
    var plastic = 0.0;
    let end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.edge_count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < end; k += WORKGROUP_SIZE) {
        let el = soft_elements[r.first_edge + k];
        let volume = el.q0.w;
        let mu = el.q1.w;
        let lambda = el.q2.w;
        if (!(volume > 0.0) || !(lambda > 0.0)) { continue; }
        // O elemento caído (spec 045, T094): a energia que tinha ao cair entra como dissipada.
        if (bond_broken(el.break_strain)) {
            plastic += el.released;
            continue;
        }
        // A energia que o escoamento dissipou no elemento (spec 045, T082), por volume de repouso.
        plastic += volume * el.dissipated;
        let f = fem_deformation(
            soft_nodes[el.i0].pos.xyz, soft_nodes[el.i1].pos.xyz, soft_nodes[el.i2].pos.xyz, soft_nodes[el.i3].pos.xyz,
            el.q0.xyz, el.q1.xyz, el.q2.xyz,
        );
        elastic += volume * fem_energy_density(f, mu, lambda);
    }
    let n = soft_energy_node_terms(r, chunk, lane);
    return SoftEnergyTerms(vec4f(n.xy, elastic, n.z), plastic);
}
