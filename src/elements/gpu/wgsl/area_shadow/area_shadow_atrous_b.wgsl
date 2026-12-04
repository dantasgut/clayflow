// Segunda passada do filtro: de `work` para a saída que o desenho lê, passo 2; o segundo jogo (as luzes além da quarta)
// só com elas na cena.
// Requer: area_shadow_filter, asp; as_work, as_work_b (leitura), as_output_out, as_output_b_out (escrita).

@compute @workgroup_size(8, 8)
fn area_shadow_atrous_b_main(@builtin(global_invocation_id) gid: vec3u) {
    let dim = textureDimensions(as_work);
    if (gid.x >= dim.x || gid.y >= dim.y) { return; }
    textureStore(as_output_out, vec2i(gid.xy), as_atrous(as_work, vec2i(gid.xy), 2));
    if (asp.count > 4u) { textureStore(as_output_b_out, vec2i(gid.xy), as_atrous(as_work_b, vec2i(gid.xy), 2)); }
}
