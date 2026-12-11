// A fase estreita entre poliedros (spec 046, R6): caixa e casco sem arredondamento, por eixos separadores
// (`sat.wgsl`) — a feição vencedora, a face incidente recortada pelos lados da de referência (até quatro pontos), ou a
// aresta contra aresta. A referência em 64 bits é `physics/reference/pairs.ts` (`polyhedraPair`).
// Requer: `collision_narrow`, `sat`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_narrow_sat_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let pair = collision_narrow_pair(COLLISION_CLASS_POLYHEDRA, gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
    if (!pair.valid) { return; }
    var m = sat_manifold(pair.a, pair.b, pair.margin);
    collision_contacts_emit(pair.ia, pair.ib, pair.a, pair.b, &m);
}
