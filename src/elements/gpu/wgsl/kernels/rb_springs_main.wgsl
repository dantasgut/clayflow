// As molas (P4): ver `rb_joints.wgsl`. Uma invocação por mola: a força é explícita (o estado do começo do substep), e o
// impulso soma nos dois corpos em ponto fixo (`body_delta`, a mesma soma do Jacobi dos contatos) — o resultado não
// depende da ordem das invocações; `rb_apply_body_delta_main` o aplica.
// Requer: rb_joints (as funções), rb_springs, rb_spring_live, body_delta, fixed_point, lcp_state.

// Soma no corpo `b` o impulso `p` no ponto de braço `r` (zero no corpo fixo).
fn rb_spring_push(b: u32, r: vec3f, p: vec3f) {
    let w = bodies[b].pos.w;
    if (w == 0.0) { return; }
    let dv = clamp(w * p, vec3f(-RB_FIXED_LIMIT), vec3f(RB_FIXED_LIMIT));
    let dw = clamp(rb_inertia_apply(b, cross(r, p)), vec3f(-RB_FIXED_LIMIT), vec3f(RB_FIXED_LIMIT));
    atomicAdd(&body_delta[b].dv_x, fixed_from_f32(dv.x, RB_FIXED_SCALE));
    atomicAdd(&body_delta[b].dv_y, fixed_from_f32(dv.y, RB_FIXED_SCALE));
    atomicAdd(&body_delta[b].dv_z, fixed_from_f32(dv.z, RB_FIXED_SCALE));
    atomicAdd(&body_delta[b].dw_x, fixed_from_f32(dw.x, RB_FIXED_SCALE));
    atomicAdd(&body_delta[b].dw_y, fixed_from_f32(dw.y, RB_FIXED_SCALE));
    atomicAdd(&body_delta[b].dw_z, fixed_from_f32(dw.z, RB_FIXED_SCALE));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_springs_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= arrayLength(&rb_springs)) { return; }
    if (!pool_live(rb_spring_live[k >> 5u], k)) { return; }
    let dt = rb_params.gravity.w;
    let s = rb_springs[k];
    let a = s.bodyA;
    let b = s.bodyB;
    if (a >= rb_params.body_count || b >= rb_params.body_count || a == b) { return; }
    let ra = rb_arm(a, s.anchorA.xyz);
    let rb = rb_arm(b, s.anchorB.xyz);
    let d = rb_offset(a, b) + rb - ra;
    let len = length(d);
    if (len < 1.0e-9) { return; }
    let n = d / len;
    let closing = dot(rb_point_velocity(b, rb) - rb_point_velocity(a, ra), n);
    // A força no corpo B (o oposto no A), pelo substep.
    let p = -(s.stiffness * (len - s.restLength) + s.damping * closing) * dt * n;
    rb_spring_push(b, rb, p);
    rb_spring_push(a, ra, -p);
}
