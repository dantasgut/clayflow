// Nó `set.realizeCopies` (spec 049): cada cópia da peça vira os vértices e os triângulos dela. O vértice
// i = cópia · V + v é o vértice v da peça, escalado por eixo, girado pelo quatérnio da cópia e levado à posição dela
// (R · (S · p) + T); a normal segue pela inversa transposta (R · (n / S), normalizada). O triângulo i = cópia · T + t é o
// triângulo t da peça, com os índices deslocados pela cópia. A origem de cada elemento é o da peça.
// Requer: set_common, set_count, realize_copies, set_instances_in, realize_copies_list, a malha da peça e a de saída,
// set_write_point_origin, set_write_face_origin.

fn realize_copies_rotate(q: vec4f, v: vec3f) -> vec3f {
    let t = 2.0 * cross(q.xyz, v);
    return v + q.w * t + cross(q.xyz, t);
}

// A direção da normal sob a escala por eixo: n / S, escrita pelos cofatores (n · (S.y S.z, S.x S.z, S.x S.y), com o
// sinal do determinante) para valer também com um eixo de escala zero.
fn realize_copies_normal_scale(n: vec3f, s: vec3f) -> vec3f {
    let side = select(1.0, -1.0, s.x * s.y * s.z < 0.0);
    return n * vec3f(s.y * s.z, s.x * s.z, s.x * s.y) * side;
}

@compute @workgroup_size(SCAN_GROUP)
fn realize_copies_vertices_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(realize_copies.vertices_slot, 0u)) { return; }
    let per = set_count_level(realize_copies.piece_vertices_slot, 0u);
    let v = i % per;
    let c = set_instances_in[realize_copies_list[i / per]];
    let m = mesh_vertices_in[v];
    let q = vec4f(c.rx, c.ry, c.rz, c.rw);
    let s = vec3f(c.sx, c.sy, c.sz);
    let p = realize_copies_rotate(q, vec3f(m.px, m.py, m.pz) * s) + vec3f(c.px, c.py, c.pz);
    var n = realize_copies_rotate(q, realize_copies_normal_scale(vec3f(m.nx, m.ny, m.nz), s));
    let len = length(n);
    if (len > 0.0) { n = n / len; } else { n = realize_copies_rotate(q, vec3f(m.nx, m.ny, m.nz)); }
    mesh_vertices_out[i] = MeshVertex(p.x, p.y, p.z, n.x, n.y, n.z, m.u, m.v);
    set_write_point_origin(i, SetOrigin(v, v, v, 0u, 1.0, 0.0, 0.0, 0.0));
}

@compute @workgroup_size(SCAN_GROUP)
fn realize_copies_triangles_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(realize_copies.triangles_slot, 0u)) { return; }
    let per = set_count_level(realize_copies.piece_triangles_slot, 0u);
    let t = i % per;
    let shift = (i / per) * set_count_level(realize_copies.piece_vertices_slot, 0u);
    let m = mesh_triangles_in[t];
    mesh_triangles_out[i] = MeshTriangle(m.a + shift, m.b + shift, m.c + shift);
    set_write_face_origin(i, SetOrigin(t, t, t, 0u, 1.0, 0.0, 0.0, 0.0));
}
