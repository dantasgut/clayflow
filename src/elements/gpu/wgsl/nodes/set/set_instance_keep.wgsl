// Nó `set.instanceOnPoints` (spec 049), predicado da compactação estável: o ponto recebe uma cópia quando a regra
// `selection` passa de 0,5 (avaliada com a posição, a normal, o índice e os atributos do ponto).
// Requer: set_points_in, set_load_point_attributes, instance_selection.

fn compact_keep(i: u32) -> bool {
    set_load_point_attributes(i);
    let m = set_points_in[i];
    return instance_selection(vec3f(m.px, m.py, m.pz), vec3f(m.nx, m.ny, m.nz), vec2f(0.0), i) > 0.5;
}

fn compact_value(i: u32) -> u32 {
    return i;
}
