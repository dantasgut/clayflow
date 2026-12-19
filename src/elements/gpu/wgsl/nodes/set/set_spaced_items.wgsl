// Nó `set.distributeSpaced` (spec 049): o lugar de cada candidato aceito pela densidade (`spaced_list`, em ordem) como
// item da grade de células; os além da contagem aceita ficam fora da grade (w < 0).
// Requer: set_common, spaced, spaced_records, spaced_list, spaced_items_out, distribute_sample.

@compute @workgroup_size(SCAN_GROUP)
fn spaced_items_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= spaced.capacity) { return; }
    if (i < spaced_records[1].count) {
        spaced_items_out[i] = vec4f(distribute_sample(spaced_list[i]).position, 1.0);
    } else {
        spaced_items_out[i] = vec4f(0.0, 0.0, 0.0, -1.0);
    }
}
