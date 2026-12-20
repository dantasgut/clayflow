// Nó `set.meshToPoints` por face (spec 049): o ponto i é o centro do triângulo i, com a normal unitária da face
// ((b − a) × (c − a); a do primeiro vértice na face degenerada). A origem são os três vértices, com um terço cada.
// Requer: set_common, set_count, mesh_to_points, mesh_vertices_in, mesh_triangles_in, set_points_out,
// set_write_point_origin.

@compute @workgroup_size(SCAN_GROUP)
fn mesh_to_points_faces_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(mesh_to_points.elements_slot, 0u)) { return; }
    let t = mesh_triangles_in[i];
    let a = mesh_vertices_in[t.a];
    let b = mesh_vertices_in[t.b];
    let c = mesh_vertices_in[t.c];
    let pa = vec3f(a.px, a.py, a.pz);
    let pb = vec3f(b.px, b.py, b.pz);
    let pc = vec3f(c.px, c.py, c.pz);
    let p = (pa + pb + pc) / 3.0;
    let across = cross(pb - pa, pc - pa);
    let area = length(across);
    var n = vec3f(a.nx, a.ny, a.nz);
    if (area > 0.0) { n = across / area; }
    set_points_out[i] = SetPoint(p.x, p.y, p.z, n.x, n.y, n.z);
    let third = 1.0 / 3.0;
    set_write_point_origin(i, SetOrigin(t.a, t.b, t.c, 0u, third, third, third, 0.0));
}
