// As juntas (P4): ver `rb_joints.wgsl`. Requer: rb_joints (as funções), rb_joints_pool, rb_joint_live.

/** Resolve a junta `k` uma vez. */
fn rb_joint_solve(k: u32, inv_dt: f32) {
    let j = rb_joints_pool[k];
    let a = j.bodyA;
    let b = j.bodyB;
    if (a >= rb_params.body_count || b >= rb_params.body_count || a == b) { return; }
    let wa = bodies[a].pos.w;
    let wb = bodies[b].pos.w;
    if (wa + wb == 0.0) { return; }
    let ra = rb_arm(a, j.anchorA.xyz);
    let rb = rb_arm(b, j.anchorB.xyz);
    // O ponto em comum.
    {
        let c = rb_offset(a, b) + rb - ra;
        let v = rb_point_velocity(b, rb) - rb_point_velocity(a, ra);
        // A massa efetiva: K·x = (w_A + w_B)·x − r_A × (I_A⁻¹(r_A × x)) − r_B × (I_B⁻¹(r_B × x)).
        var cols: array<vec3f, 3>;
        for (var e = 0u; e < 3u; e++) {
            var x = vec3f(0.0);
            x[e] = 1.0;
            cols[e] = (wa + wb) * x - cross(ra, rb_inertia_apply(a, cross(ra, x)))
                - cross(rb, rb_inertia_apply(b, cross(rb, x)));
        }
        let p = mat3_inverse(mat3x3f(cols[0], cols[1], cols[2])) * (-(v + RB_JOINT_BIAS * inv_dt * c));
        rb_apply_impulse(b, rb, p);
        rb_apply_impulse(a, ra, -p);
    }
    if (j.kind != RB_JOINT_HINGE && j.kind != RB_JOINT_FIXED) { return; }
    // A rotação relativa: a velocidade angular relativa e o desalinhamento (um vetor de rotação pequeno, no mundo).
    var error = vec3f(0.0);
    var axis = vec3f(0.0);
    if (j.kind == RB_JOINT_HINGE) {
        axis = quat_rotate_vec(bodies[a].rot, j.axisA.xyz);
        error = cross(axis, quat_rotate_vec(bodies[b].rot, j.axisB.xyz));
    } else {
        let target_b = quat_mul(bodies[a].rot, j.rest);
        var q = quat_mul(bodies[b].rot, vec4f(-target_b.xyz, target_b.w));
        if (q.w < 0.0) { q = -q; }
        error = 2.0 * q.xyz;
    }
    var t = (bodies[b].omega.xyz - bodies[a].omega.xyz) + RB_JOINT_BIAS * inv_dt * error;
    // A dobradiça deixa livre a rotação em volta do eixo.
    t = t - axis * dot(axis, t);
    var cols: array<vec3f, 3>;
    for (var e = 0u; e < 3u; e++) {
        var x = vec3f(0.0);
        x[e] = 1.0;
        cols[e] = rb_inertia_apply(a, x) + rb_inertia_apply(b, x);
    }
    var l = mat3_inverse(mat3x3f(cols[0], cols[1], cols[2])) * (-t);
    l = l - axis * dot(axis, l);
    rb_apply_angular(b, l);
    rb_apply_angular(a, -l);
}

@compute @workgroup_size(1)
fn rb_joints_main() {
    let dt = rb_params.dt_frame;
    if (dt < 1.0e-12) { return; }
    let count = min(arrayLength(&rb_joints_pool), RB_JOINT_BUDGET);
    for (var it = 0u; it < RB_JOINT_ITERATIONS; it++) {
        for (var k = 0u; k < RB_JOINT_BUDGET; k++) {
            if (k >= count) { break; }
            if (pool_live(rb_joint_live[k >> 5u], k)) { rb_joint_solve(k, 1.0 / dt); }
        }
    }
}
