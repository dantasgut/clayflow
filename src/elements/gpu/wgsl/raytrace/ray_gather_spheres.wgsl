// Cópia das partículas de um corpo (ou dos vértices de uma geometria desenhada como sprites) para a estrutura de raios,
// como esferas (spec 033, R1): duas palavras por esfera — o centro e o raio, e a radiância que a partícula emite (spec
// 047, T068 e T070: `particle_emitted`, pelo material e pelos atributos dela; zero na que não emite e na que saiu de
// cena), que o amostrador de emissores e os acertos dos raios leem.
// Requer: WORKGROUP_SIZE, NONE, ray_common, position_block, build, src_particles, ray_geometry_out, particle_emission.

@compute @workgroup_size(WORKGROUP_SIZE)
fn ray_gather_spheres_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= build.count) { return; }
    // A esfera local à âncora do domínio (spec 044): a diferença exata a partir do bloco da partícula.
    let slot = build.first + i;
    let base = slot * build.strideVec4;
    var p = src_particles[base + build.posOffsetVec4].xyz;
    let present = all(abs(p) < vec3f(1e30));
    if (build.blockOffsetVec4 != NONE) {
        p = relative_point(bitcast<vec4i>(src_particles[base + build.blockOffsetVec4]).xyz, p, build.anchor.xyz,
            vec3f(0.0));
    }
    var emitted = vec3f(0.0);
    if (present && build.emission.x > 0.0) {
        var tint = vec3f(1.0);
        if (build.colorOffsetVec4 != NONE) { tint = src_particles[base + build.colorOffsetVec4].rgb; }
        emitted = particle_emitted(slot, build.tint.rgb * particle_look_color(slot, vec4f(tint, 1.0)).rgb,
            build.emission.xy);
    }
    let w = build.primFirst + (build.primBase + i) * RAY_SPHERE_WORDS;
    ray_geometry_out[w] = RayGeometry(bitcast<vec4u>(vec4f(p, build.radius)));
    ray_geometry_out[w + 1u] = RayGeometry(bitcast<vec4u>(vec4f(emitted, 0.0)));
}
