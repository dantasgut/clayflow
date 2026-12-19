// Nó `set.deleteGeometry` por face (spec 049), predicado da compactação estável dos triângulos: fica a face em que a
// regra `selection` não passa de 0,5 — avaliada no centro, com a normal unitária da face ((b − a) × (c − a); zero na
// degenerada), a média das coordenadas de textura e os atributos da face.
// Requer: mesh_vertices_in, mesh_triangles_in, set_load_face_attributes, delete_selection.

fn compact_keep(i: u32) -> bool {
    set_load_face_attributes(i);
    let t = mesh_triangles_in[i];
    let va = mesh_vertices_in[t.a];
    let vb = mesh_vertices_in[t.b];
    let vc = mesh_vertices_in[t.c];
    let pa = vec3f(va.px, va.py, va.pz);
    let pb = vec3f(vb.px, vb.py, vb.pz);
    let pc = vec3f(vc.px, vc.py, vc.pz);
    let across = cross(pb - pa, pc - pa);
    let area = length(across);
    var normal = vec3f(0.0);
    if (area > 0.0) { normal = across / area; }
    let uv = (vec2f(va.u, va.v) + vec2f(vb.u, vb.v) + vec2f(vc.u, vc.v)) / 3.0;
    return !(delete_selection((pa + pb + pc) / 3.0, normal, uv, i) > 0.5);
}

fn compact_value(i: u32) -> u32 {
    return i;
}
