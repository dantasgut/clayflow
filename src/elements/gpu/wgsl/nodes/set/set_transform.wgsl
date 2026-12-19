// Nó `set.transform` (spec 049): cada vértice da malha vai para R · (S · p) + T — a escala `scale` por eixo, a rotação
// `rotation` (quatérnio unitário x, y, z, w) e a translação `translation`. A normal segue pela inversa transposta:
// R · (n / S), normalizada (sem mudança com a escala uniforme; com a normal esmagada a zero, só girada). uv e
// triângulos seguem iguais.
// Requer: set_common, set_count, transform_params, mesh_vertices_in, mesh_vertices_out.

fn transform_rotate(q: vec4f, v: vec3f) -> vec3f {
    let t = 2.0 * cross(q.xyz, v);
    return v + q.w * t + cross(q.xyz, t);
}

// A direção da normal sob a escala por eixo: n / S, escrita pelos cofatores (n · (S.y S.z, S.x S.z, S.x S.y), com o
// sinal do determinante) para valer também com um eixo de escala zero.
fn transform_normal_scale(n: vec3f, s: vec3f) -> vec3f {
    let side = select(1.0, -1.0, s.x * s.y * s.z < 0.0);
    return n * vec3f(s.y * s.z, s.x * s.z, s.x * s.y) * side;
}

@compute @workgroup_size(SCAN_GROUP)
fn transform_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(transform_params.vertices_slot, 0u)) { return; }
    let m = mesh_vertices_in[i];
    let s = transform_params.scale.xyz;
    let q = transform_params.rotation;
    let p = transform_rotate(q, vec3f(m.px, m.py, m.pz) * s) + transform_params.translation.xyz;
    var n = transform_rotate(q, transform_normal_scale(vec3f(m.nx, m.ny, m.nz), s));
    let len = length(n);
    if (len > 0.0) { n = n / len; } else { n = transform_rotate(q, vec3f(m.nx, m.ny, m.nz)); }
    mesh_vertices_out[i] = MeshVertex(p.x, p.y, p.z, n.x, n.y, n.z, m.u, m.v);
}
