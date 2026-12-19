// As chaves da ordenação de trás para a frente das partículas de um corpo de material transparente (spec 047, T038):
// para cada entrada da lista do descarte (`ps_list`, as visíveis), a distância à câmera ao longo do eixo da vista, em
// 24 bits invertidos — a ordenação crescente (`RadixSort`, estável) põe a mais distante primeiro. As entradas além das
// aceitas pelo descarte (`ps_count[0]`, o contador da compactação) recebem a maior chave e ficam no fim, fora do que o
// desenho indireto lê.
// Requer: cameras, particles, pc_body (as palavras do corpo do descarte: PC_FIRST, PC_STRIDE, PC_POS, PC_BLOCK),
// ps_list, ps_count, ps_keys.

/** A maior chave (24 bits). */
const PS_KEY_MAX: u32 = 0xFFFFFFu;

@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_depth_keys_main(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if (i >= arrayLength(&ps_keys)) { return; }
    if (i >= ps_count[0]) {
        ps_keys[i] = PS_KEY_MAX;
        return;
    }
    let base = (pc_body[0] + ps_list[i]) * pc_body[1];
    var block = vec3i(0);
    if (pc_body[4] != NONE) { block = bitcast<vec4i>(particles[base + pc_body[4]]).xyz; }
    let center = relative_point(block, particles[base + pc_body[2]].xyz,
        cameras[active_camera.slot].block.xyz, cameras[active_camera.slot].origin.xyz);
    // A distância à frente da câmera (a vista olha para −z); o float positivo é monótono nos bits dele.
    let distance = max(-(cameras[active_camera.slot].view * vec4f(center, 1.0)).z, 0.0);
    ps_keys[i] = PS_KEY_MAX - min(bitcast<u32>(distance) >> 8u, PS_KEY_MAX);
}
