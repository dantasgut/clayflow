// Nó `set.instancesOutput` (spec 049): a instância k da peça recebe a intenção de `Transform` da cópia k da peça — a
// cópia `instances_list[k]` do conjunto de entrada, com a posição, a rotação e a escala dela, locais à entidade dona do
// grafo — no slot `first + k` do pool `Transform`. As posições além das cópias da peça (a quantidade vem do registro de
// contagem) ficam de escala zero: instância nula, que o desenho, a sombra e os raios ignoram. Uma invocação por
// posição da faixa.
// Requer: set_common, set_count, instances_output, set_instances_in, instances_list, instances_transforms.

@compute @workgroup_size(SCAN_GROUP)
fn instances_output_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = set_invocation(gid, nwg);
    if (k >= instances_output.capacity) { return; }
    var t: Transform;
    t.position = vec4f(0.0, 0.0, 0.0, 1.0);
    t.rotation = vec4f(0.0, 0.0, 0.0, 1.0);
    t.scale = vec4f(0.0);
    t.block = vec4i(0);
    if (k < set_count_level(instances_output.count_slot, 0u)) {
        let c = set_instances_in[instances_list[k]];
        t.position = vec4f(c.px, c.py, c.pz, 1.0);
        t.rotation = vec4f(c.rx, c.ry, c.rz, c.rw);
        t.scale = vec4f(c.sx, c.sy, c.sz, 1.0);
    }
    instances_transforms[instances_output.first + k] = t;
}
