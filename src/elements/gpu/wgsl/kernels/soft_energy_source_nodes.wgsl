// Fonte da energia de um corpo mole de nós sem termo elástico (ponto `soft_energy_source`, spec 037): o FEM sem
// tetraedros na cena e o XPBD sem restrições na cena.
// Requer: soft_energy_nodes.

fn soft_energy_source_terms(r: SoftBodyRange, chunk: u32, lane: u32) -> SoftEnergyTerms {
    let n = soft_energy_node_terms(r, chunk, lane);
    return SoftEnergyTerms(vec4f(n.xy, 0.0, n.z), 0.0);
}
