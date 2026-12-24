// O colisor de superfície de níveis de altura (spec 050, modo 2): leva ao campo do colisor os níveis que o grafo de
// geometria do terreno gravou no quadro anterior (`levels`: as grades e as alturas) e escreve o cabeçalho — a caixa, a
// inversa da matriz de mundo do dono e a matriz normal. O layout é o de `surface_collider_hit.wgsl`.
// Requer: levels_copy, levels_in, bake_field, bake_worlds, xform_affine, position_block, WORKGROUP_SIZE, NONE.

const SCL_HEADER: u32 = 64u;

fn scl_put(k: u32, v: f32) {
    bake_field[levels_copy.first + k] = v;
}

fn scl_put4(k: u32, v: vec4f) {
    scl_put(k, v.x);
    scl_put(k + 1u, v.y);
    scl_put(k + 2u, v.z);
    scl_put(k + 3u, v.w);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn scl_copy_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    let levels = levels_copy.levels;
    let samples = levels_copy.samples;
    let count = 4u * levels + levels * samples * samples;
    if (i < count) { scl_put(SCL_HEADER + i, levels_in[i]); }
    if (i != 0u) { return; }
    // O cabeçalho: a caixa é o quadrado do último nível; em altura, tudo.
    let last = 4u * (levels - 1u);
    let side = f32(samples - 1u) * levels_in[last + 2u];
    scl_put4(0u, vec4f(levels_in[last], -3.0e38, levels_in[last + 1u], 0.0));
    scl_put4(4u, vec4f(levels_in[last] + side, 3.0e38, levels_in[last + 1u] + side, 0.0));
    var world = mat4x4f(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(0.0, 0.0, 0.0, 1.0));
    var normal_m = mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    if (levels_copy.world_slot != NONE) {
        let w = bake_worlds[levels_copy.world_slot];
        world = w.world;
        normal_m = w.normal;
        // A física vê o mundo em f32 absoluto (até a âncora por domínio): o bloco somado à translação.
        world[3] = vec4f(block_absolute(w.block.xyz, world[3].xyz), 1.0);
    }
    let inverse = affine_inverse(world);
    for (var k = 0u; k < 4u; k++) { scl_put4(8u + 4u * k, inverse[k]); }
    for (var k = 0u; k < 3u; k++) { scl_put4(24u + 4u * k, vec4f(normal_m[k], 0.0)); }
    scl_put(36u, length(world[1].xyz));
    scl_put(37u, bitcast<f32>(1u));
    scl_put(40u, 0.0);
    scl_put(56u, bitcast<f32>(samples));
    scl_put(57u, bitcast<f32>(levels));
    scl_put(58u, bitcast<f32>(samples));
    scl_put(59u, bitcast<f32>(SCL_HEADER + count));
    scl_put(60u, bitcast<f32>(2u));
    scl_put(61u, levels_copy.margin);
    scl_put(62u, bitcast<f32>(0u));
    scl_put(63u, bitcast<f32>(0u));
}
