// As caixas das folhas de triângulos e de esferas (spec 033, R1): calculadas da geometria copiada (`ray_prim_box`), para
// a subida de `ray_refit.wgsl`.
// Requer: WORKGROUP_SIZE, ray_refit, ray_prim_box.

@compute @workgroup_size(WORKGROUP_SIZE)
fn ray_leaves_triangles_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = ray_refit_index(gid3, nwg);
    if (j >= build.leaves) { return; }
    let box = ray_leaf_triangles_box(ray_leaf_prim(j));
    ray_set_leaf(j, box[0], box[1]);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn ray_leaves_spheres_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = ray_refit_index(gid3, nwg);
    if (j >= build.leaves) { return; }
    let box = ray_sphere_box(ray_leaf_prim(j));
    ray_set_leaf(j, box[0], box[1]);
}
