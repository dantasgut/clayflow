// Construção de um colisor de malha cuja fonte é uma `GraphGeometry` (spec 049, T044), passada 0: os triângulos da
// geometria — vértices (`mesh_src_vertices`) e índices (`mesh_src_indices`), escritos pela GPU, a contagem viva no
// registro indireto (`mesh_src_indirect[0]` índices) — viram os vértices não indexados do colisor (`mesh_vertices_out`,
// três por triângulo, `x, y, z, 1`). Os triângulos além da contagem repetem o primeiro (ficam sobre a malha: não somam
// caixa nem semente nova); sem nenhum triângulo, todos os vértices ficam na origem do espaço da entidade.
// Requer: struct SurfaceBakeParams; surface_collider_common; mesh_src_vertices, mesh_src_indices, mesh_src_indirect,
// mesh_vertices_out.

@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_gather_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (t >= bake.tris) { return; }
    let live = min(mesh_src_indirect[0] / 3u, bake.tris);
    let s = select(0u, t, t < live);
    for (var k = 0u; k < 3u; k++) {
        var p = vec3f(0.0);
        if (live > 0u) {
            let v = mesh_src_vertices[mesh_src_indices[s * 3u + k]];
            p = vec3f(v.px, v.py, v.pz);
        }
        mesh_vertices_out[t * 3u + k].position = vec4f(p, 1.0);
    }
}
