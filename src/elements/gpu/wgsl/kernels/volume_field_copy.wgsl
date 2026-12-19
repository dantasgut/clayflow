// A grade de um campo de volume (spec 047, T050): os nós da grade do `FogVolume` (`vf_source`, as palavras dela:
// `vf_body[2]` por nó — a densidade e, na grade com temperatura e cor, a temperatura na segunda) copiados para o pool
// dos campos de volume (`volume_field_cells`, na arena da GPU), a partir de `vf_body[0]`. Uma invocação por nó.
// Requer: vf_body, vf_source, volume_field_cells.

@compute @workgroup_size(WORKGROUP_SIZE)
fn volume_field_copy_main(@builtin(global_invocation_id) id: vec3u) {
    let node = id.x;
    if (node >= vf_body[1]) { return; }
    let words = vf_body[2];
    var temperature = 0.0;
    if (words >= 5u) { temperature = vf_source[node * words + 1u]; }
    volume_field_cells[vf_body[0] + node] = VolumeFieldGrid(vf_source[node * words], temperature);
}
