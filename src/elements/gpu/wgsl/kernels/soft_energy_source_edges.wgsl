// Fonte da energia de um corpo XPBD com as arestas (ponto `soft_energy_source`, spec 037): no bloco `chunk`, as
// partículas e a fatia estriada das arestas do corpo, ½·C²/α de cada restrição de distância com complacência α > 0
// (C = |pⱼ − pᵢ| − repouso: a energia de que o XPBD é a minimização); α = 0 é restrição rígida, sem energia definida.
// E, na spec 045 (T075), a flexão das dobradiças, o volume dos tetraedros e a haste de Cosserat, cada uma com a energia
// de que o XPBD é a minimização.
// Requer: WORKGROUP_SIZE, SOFT_ENERGY_CHUNK, constants, quat, soft_energy_nodes, soft_nodes, soft_edges, soft_bends,
// soft_volumes, soft_segments.

fn soft_energy_source_terms(r: SoftBodyRange, chunk: u32, lane: u32) -> SoftEnergyTerms {
    var elastic = 0.0;
    // A energia que as ligações rompidas soltaram (spec 045, T094): dissipada, no lugar da elástica delas.
    var dissipated = 0.0;
    let end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.edge_count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < end; k += WORKGROUP_SIZE) {
        let e = soft_edges[r.first_edge + k];
        if (bond_broken(e.break_strain)) {
            dissipated += e.released;
        } else if (e.compliance > 0.0) {
            let c = length(soft_nodes[e.j].pos.xyz - soft_nodes[e.i].pos.xyz) - e.rest_length;
            elastic += 0.5 * c * c / e.compliance;
        }
    }
    // A flexão (spec 045, T075): ½·C²/α da dobradiça, C = θ − θ₀ no intervalo (−π, π].
    let bend_end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.bend_count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < bend_end; k += WORKGROUP_SIZE) {
        let h = soft_bends[r.first_bend + k];
        if (bond_broken(h.break_strain)) {
            dissipated += h.released;
        } else if (h.compliance > 0.0) {
            let xa = soft_nodes[h.a].pos.xyz;
            let xb = soft_nodes[h.b].pos.xyz;
            let xc = soft_nodes[h.c].pos.xyz;
            let xd = soft_nodes[h.d].pos.xyz;
            let e = xd - xc;
            let n1 = cross(xc - xa, xd - xa);
            let n2 = cross(xd - xb, xc - xb);
            if (length(e) > 1e-8 && dot(n1, n1) > 1e-20 && dot(n2, n2) > 1e-20) {
                var c = atan2(dot(cross(n1, n2), e) / length(e), dot(n1, n2)) - h.rest_angle;
                c = c - TAU * round(c / TAU);
                elastic += 0.5 * c * c / h.compliance;
            }
        }
    }
    // O volume (T075): ½·C²/α do tetraedro, C = V − V₀.
    let volume_end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.volume_count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < volume_end; k += WORKGROUP_SIZE) {
        let t = soft_volumes[r.first_volume + k];
        if (bond_broken(t.break_strain)) {
            dissipated += t.released;
        } else if (t.compliance > 0.0) {
            let xa = soft_nodes[t.a].pos.xyz;
            let c = dot(soft_nodes[t.b].pos.xyz - xa, cross(soft_nodes[t.c].pos.xyz - xa, soft_nodes[t.d].pos.xyz - xa))
                / 6.0 - t.rest_volume;
            elastic += 0.5 * c * c / t.compliance;
        }
    }
    // A haste de Cosserat (T075): o estiramento e o cisalhamento, ½·Σ C²/α com C = Rᵀ(xⱼ − xᵢ) − l·e₃, e a flexão e a
    // torção, ½·Σ C²/α com C = Im(q̄ₖ qₖ₊₁) − Ω₀ (os componentes com α > 0).
    let segment_end = min((chunk + 1u) * SOFT_ENERGY_CHUNK, r.segment_count);
    for (var k = chunk * SOFT_ENERGY_CHUNK + lane; k < segment_end; k += WORKGROUP_SIZE) {
        let s = soft_segments[r.first_segment + k];
        let cs = quat_rotate_vec_inv(s.q, soft_nodes[s.j].pos.xyz - soft_nodes[s.i].pos.xyz)
            - vec3f(0.0, 0.0, s.rest_length);
        if (bond_broken(s.break_strain)) {
            dissipated += s.released;
        } else {
            for (var c = 0u; c < 3u; c++) {
                if (s.stretch[c] > 0.0) { elastic += 0.5 * cs[c] * cs[c] / s.stretch[c]; }
            }
        }
        if (s.has_next != 0u) {
            let next = soft_segments[r.first_segment + k + 1u].q;
            var o = quat_mul(vec4f(-s.q.xyz, s.q.w), next);
            o = select(o, -o, o.w < 0.0);
            let cb = o.xyz - s.rest.xyz;
            for (var c = 0u; c < 3u; c++) {
                if (s.bend[c] > 0.0) { elastic += 0.5 * cb[c] * cb[c] / s.bend[c]; }
            }
        }
    }
    let n = soft_energy_node_terms(r, chunk, lane);
    return SoftEnergyTerms(vec4f(n.xy, elastic, n.z), dissipated);
}
