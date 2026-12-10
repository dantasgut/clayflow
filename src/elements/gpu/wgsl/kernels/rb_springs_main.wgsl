// As molas (P4): ver `rb_joints.wgsl`. Requer: rb_joints (as funções), rb_springs, rb_spring_live.

@compute @workgroup_size(1)
fn rb_springs_main() {
    let dt = rb_params.gravity.w;
    let count = min(arrayLength(&rb_springs), RB_JOINT_BUDGET);
    for (var k = 0u; k < RB_JOINT_BUDGET; k++) {
        if (k >= count) { break; }
        if (!pool_live(rb_spring_live[k >> 5u], k)) { continue; }
        let s = rb_springs[k];
        let a = s.bodyA;
        let b = s.bodyB;
        if (a >= rb_params.body_count || b >= rb_params.body_count || a == b) { continue; }
        let ra = rb_arm(a, s.anchorA.xyz);
        let rb = rb_arm(b, s.anchorB.xyz);
        let d = rb_offset(a, b) + rb - ra;
        let len = length(d);
        if (len < 1.0e-9) { continue; }
        let n = d / len;
        let closing = dot(rb_point_velocity(b, rb) - rb_point_velocity(a, ra), n);
        // A força no corpo B (o oposto no A), pelo substep.
        let p = -(s.stiffness * (len - s.restLength) + s.damping * closing) * dt * n;
        rb_apply_impulse(b, rb, p);
        rb_apply_impulse(a, ra, -p);
    }
}
