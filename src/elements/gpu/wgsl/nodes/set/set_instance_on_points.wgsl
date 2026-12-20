// Nó `set.instanceOnPoints` (spec 049): a cópia i fica no ponto selecionado `instance_list[i]`. A peça, a rotação e a
// escala vêm de regras avaliadas no ponto (a posição, a normal, o índice e os atributos dele):
// - `piece`: o número da peça (a parte inteira; negativo vira 0);
// - `rotation`: ângulos de Euler em radianos, aplicados em x, depois y, depois z; com `align`, depois deles a cópia é
//   girada pelo menor giro que leva o eixo +y à normal do ponto (a normal nula não gira);
// - `scale`: por eixo.
// A rotação é guardada como quatérnio unitário (x, y, z, w).
// Requer: set_common, set_count, instance_params, set_points_in, instance_list, set_instances_out,
// set_load_point_attributes, instance_piece, instance_rotation, instance_scale.

fn instance_euler(e: vec3f) -> vec4f {
    let c = cos(0.5 * e);
    let s = sin(0.5 * e);
    return vec4f(
        s.x * c.y * c.z - c.x * s.y * s.z,
        c.x * s.y * c.z + s.x * c.y * s.z,
        c.x * c.y * s.z - s.x * s.y * c.z,
        c.x * c.y * c.z + s.x * s.y * s.z,
    );
}

// O menor giro que leva +y a n (unitária); meia-volta em torno de x quando n = −y.
fn instance_align(n: vec3f) -> vec4f {
    if (n.y < -0.999999) { return vec4f(1.0, 0.0, 0.0, 0.0); }
    return normalize(vec4f(n.z, 0.0, -n.x, 1.0 + n.y));
}

fn instance_compose(a: vec4f, b: vec4f) -> vec4f {
    return vec4f(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}

@compute @workgroup_size(SCAN_GROUP)
fn instance_on_points_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= set_count_level(instance_params.instances_slot, 0u)) { return; }
    let s = instance_list[i];
    set_load_point_attributes(s);
    let m = set_points_in[s];
    let p = vec3f(m.px, m.py, m.pz);
    let n = vec3f(m.nx, m.ny, m.nz);
    let uv = vec2f(0.0);
    var q = instance_euler(instance_rotation(p, n, uv, s));
    let len = length(n);
    if (instance_params.align != 0u && len > 0.0) { q = instance_compose(instance_align(n / len), q); }
    let scale = instance_scale(p, n, uv, s);
    let piece = u32(max(instance_piece(p, n, uv, s), 0.0));
    set_instances_out[i] = SetInstance(p.x, p.y, p.z, piece, q.x, q.y, q.z, q.w, scale.x, scale.y, scale.z, s);
}
