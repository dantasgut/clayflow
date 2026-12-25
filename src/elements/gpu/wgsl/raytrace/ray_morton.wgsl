// Códigos de ordenação das primitivas de uma hierarquia (spec 033, R1): o centro da caixa de cada primitiva normalizado na
// caixa do conjunto (`ray_bounds[build.slot]`) vira um código de 30 bits — a chave da ordenação radix — com o índice
// local como valor (deslocado de `build.keyShift` bits). Caixa vazia: chave máxima (vai para o fim, folha que nenhum
// raio atinge).
// Requer: WORKGROUP_SIZE, ray_common, build, ray_aabbs_read, ray_bounds_read, ray_keys, ray_values.

// A chave da primitiva `i`: com `fit`, os bits pelos lados da caixa do conjunto (`ray_morton_fit`); sem ele, 10 bits por
// eixo (o cubo).
fn ray_morton_key(i: u32, fit: bool) -> u32 {
    let lo = ray_aabbs[i * 2u].xyz;
    let hi = ray_aabbs[i * 2u + 1u].xyz;
    // Chave de `32 − keyShift` bits (a hierarquia de cima usa menos bits: menos passadas da ordenação).
    if (lo.x > hi.x) { return NONE >> build.keyShift; }
    let base = build.slot * 8u;
    let scene_lo = vec3f(ray_unorder_f32(~ray_bounds[base]), ray_unorder_f32(~ray_bounds[base + 1u]),
        ray_unorder_f32(~ray_bounds[base + 2u]));
    let scene_hi = vec3f(ray_unorder_f32(ray_bounds[base + 4u]), ray_unorder_f32(ray_bounds[base + 5u]),
        ray_unorder_f32(ray_bounds[base + 6u]));
    let extent = max(scene_hi - scene_lo, vec3f(1e-30));
    return ray_morton_fit(((lo + hi) * 0.5 - scene_lo) / extent, select(vec3f(1.0), extent, fit)) >> build.keyShift;
}

// A ordem de sempre (10 bits por eixo): a árvore dos pares da colisão, onde a ordem das formas decide a ordem em que o
// solver vê os contatos.
@compute @workgroup_size(WORKGROUP_SIZE)
fn ray_morton_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= build.count) { return; }
    ray_values[i] = i;
    ray_keys[i] = ray_morton_key(i, false);
}

// A ordem pelos lados da caixa: a estrutura de raios (a malha de um terreno ou de um mar numa caixa de quilômetros por
// metros).
@compute @workgroup_size(WORKGROUP_SIZE)
fn ray_morton_fit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= build.count) { return; }
    ray_values[i] = i;
    ray_keys[i] = ray_morton_key(i, true);
}
