// Nó `set.instancesOutput` (spec 049): a cópia i da peça é a cópia `instances_list[i]` do conjunto de entrada, escrita
// como a matriz dela (`world = T·R·S`, `normal = R·S⁻¹`, no referencial da entidade dona do grafo) em
// `instances_worlds[peça · capacidade + i]`. Despacho indireto pelo registro de contagem da peça no alvo.
// Requer: set_common, set_count, instances_output, set_instances_in, instances_list, instances_worlds, xform_trs.

@compute @workgroup_size(SCAN_GROUP)
fn instances_output_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(instances_output.draw_slot, 0u)) { return; }
    let c = set_instances_in[instances_list[i]];
    let q = vec4f(c.rx, c.ry, c.rz, c.rw);
    let s = vec3f(c.sx, c.sy, c.sz);
    var w: InstanceWorld;
    w.world = trs_world(vec3f(c.px, c.py, c.pz), q, s);
    w.normal = trs_normal(q, s);
    instances_worlds[instances_output.piece * instances_output.capacity + i] = w;
}
