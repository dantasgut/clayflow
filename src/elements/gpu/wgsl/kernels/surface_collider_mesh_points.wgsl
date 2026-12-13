// Construção de um colisor de malha (P2), passada 1: os vértices dos triângulos (`mesh_vertices`, três por triângulo,
// no espaço da entidade) copiados para as amostras de cada cópia, com a caixa acumulada como na superfície paramétrica.
// A normal fica zero: o sinal da distância sai da normal da face (`scb_distance_finish_main`).
// Requer: struct SurfaceBakeParams; surface_collider_common; mesh_vertices, bake_points, bake_bounds.

@compute @workgroup_size(WORKGROUP_SIZE)
fn scb_mesh_points_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let it = scb_item(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, bake.samples);
    let i = it.i;
    let k = it.k;
    if (k >= scb_copies() || i >= arrayLength(&mesh_vertices)) { return; }
    let p = mesh_vertices[i].position.xyz;
    let o = (k * bake.samples + i) * 2u;
    bake_points[o] = vec4f(p, 1.0);
    bake_points[o + 1u] = vec4f(0.0);
    let b = k * 8u;
    atomicMin(&bake_bounds[b], scb_order(p.x));
    atomicMin(&bake_bounds[b + 1u], scb_order(p.y));
    atomicMin(&bake_bounds[b + 2u], scb_order(p.z));
    atomicMax(&bake_bounds[b + 4u], scb_order(p.x));
    atomicMax(&bake_bounds[b + 5u], scb_order(p.y));
    atomicMax(&bake_bounds[b + 6u], scb_order(p.z));
}
