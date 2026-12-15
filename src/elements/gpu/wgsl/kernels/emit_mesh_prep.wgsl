// A tabela de áreas da malha de uma fonte (spec 047, T023), na GPU, na criação e quando a malha muda (nunca por
// quadro): a área de cada triângulo e a maior delas (o máximo atômico dos bits: positivos ordenam como inteiros); o
// peso de cada um em ponto fixo relativo ao maior (a soma de todos cabe em 2³¹; o triângulo de área positiva pesa ao
// menos 1); a soma de prefixos dos pesos (`PrefixSum`, fora daqui) e o total.
// Requer: struct MeshEmitParams; recursos `mesh_params`, `mesh_vertices`, `mesh_indices`, `mesh_areas`, `mesh_weights`,
// `mesh_cumulative`, `mesh_meta_rw`.

fn prep_index(i: u32) -> u32 {
    if (mesh_params.index_u16 != 0u) {
        let w = mesh_indices[i >> 1u];
        return (w >> ((i & 1u) * 16u)) & 0xFFFFu;
    }
    return mesh_indices[i];
}

fn prep_position(v: u32) -> vec3f {
    let o = v * mesh_params.stride;
    return vec3f(mesh_vertices[o], mesh_vertices[o + 1u], mesh_vertices[o + 2u]);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_mesh_area_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (t >= mesh_params.tris) { return; }
    let p0 = prep_position(prep_index(3u * t));
    let a = 0.5 * length(cross(prep_position(prep_index(3u * t + 1u)) - p0, prep_position(prep_index(3u * t + 2u)) - p0));
    let area = select(0.0, a, a == a && a < 3.0e38);
    mesh_areas[t] = area;
    atomicMax(&mesh_meta_rw[0], bitcast<u32>(area));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_mesh_weight_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let t = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (t >= mesh_params.tris) { return; }
    let largest = bitcast<f32>(atomicLoad(&mesh_meta_rw[0]));
    let a = mesh_areas[t];
    var w = 0u;
    if (a > 0.0 && largest > 0.0) { w = max(1u, u32(a / largest * mesh_params.unit)); }
    mesh_weights[t] = w;
}

@compute @workgroup_size(1)
fn emit_mesh_total_main() {
    let n = mesh_params.tris;
    atomicStore(&mesh_meta_rw[1], mesh_cumulative[n - 1u] + mesh_weights[n - 1u]);
}
