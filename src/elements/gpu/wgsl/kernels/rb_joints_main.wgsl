// As juntas (P4): ver `rb_joints.wgsl`. Resolvidas cor a cor (`GraphColorRounds`, sobre as arestas de `rb_joint_edges.wgsl`), `RB_JOINT_ITERATIONS` passadas por
// substep (o `LCPFlow` grava as passadas). Requer: rb_joints (as funções), rb_joints_pool, rb_color_layout,
// gc_rounds_layout, gcr_state_read e gcr_order_read (o resultado da coloração das juntas).

/** O impulso ao longo do eixo livre que leva a velocidade `speed` (relativa, no eixo) ao alvo dos limites e do motor. */
fn rb_joint_axis_impulse(j: JointConstraint, value: f32, speed: f32, mass: f32, inv_dt: f32, dt_sub: f32) -> f32 {
    if (!(mass > 0.0)) { return 0.0; }
    var impulse = 0.0;
    var v = speed;
    // O motor: a velocidade alvo, com o que a força máxima dá no substep (repartido pelas passadas).
    if (j.motor.z > 0.5) {
        let cap = j.motor.y * dt_sub / f32(RB_JOINT_ITERATIONS);
        let m = clamp((j.motor.x - v) / mass, -cap, cap);
        impulse += m;
        v += m * mass;
    }
    // Os limites: fora deles, a velocidade que traz de volta (só no sentido de voltar).
    if (j.limits.z > 0.5) {
        let over = value - clamp(value, j.limits.x, j.limits.y);
        if (over < 0.0) { impulse += max((-RB_JOINT_BIAS * inv_dt * over - v) / mass, 0.0); }
        if (over > 0.0) { impulse += min((-RB_JOINT_BIAS * inv_dt * over - v) / mass, 0.0); }
    }
    return impulse;
}

/** Resolve a junta `k` uma vez. */
fn rb_joint_solve(k: u32, inv_dt: f32, dt_sub: f32) {
    let j = rb_joints_pool[k];
    let a = j.bodyA;
    let b = j.bodyB;
    if (a >= rb_params.body_count || b >= rb_params.body_count || a == b) { return; }
    // A junta quebrada (spec 045, T092) não segura mais.
    if (j.broken != 0u) { return; }
    let wa = bodies[a].pos.w;
    let wb = bodies[b].pos.w;
    if (wa + wb == 0.0) { return; }
    let ra = rb_arm(a, j.anchorA.xyz);
    let rb = rb_arm(b, j.anchorB.xyz);
    let slider = j.kind == RB_JOINT_SLIDER;
    // O eixo livre (da dobradiça e da deslizante), no mundo, pelo primeiro corpo.
    let axis = quat_rotate_vec(bodies[a].rot, j.axisA.xyz);
    // O ponto em comum (na deslizante, só o que sai do eixo).
    {
        var c = rb_offset(a, b) + rb - ra;
        var v = rb_point_velocity(b, rb) - rb_point_velocity(a, ra);
        let along = dot(c, axis);
        let along_speed = dot(v, axis);
        if (slider) {
            c = c - axis * along;
            v = v - axis * along_speed;
        }
        // A massa efetiva: K·x = (w_A + w_B)·x − r_A × (I_A⁻¹(r_A × x)) − r_B × (I_B⁻¹(r_B × x)).
        var cols: array<vec3f, 3>;
        for (var e = 0u; e < 3u; e++) {
            var x = vec3f(0.0);
            x[e] = 1.0;
            cols[e] = (wa + wb) * x - cross(ra, rb_inertia_apply(a, cross(ra, x)))
                - cross(rb, rb_inertia_apply(b, cross(rb, x)));
        }
        let mass = mat3x3f(cols[0], cols[1], cols[2]);
        var p = mat3_inverse(mass) * (-(v + RB_JOINT_BIAS * inv_dt * c));
        if (slider) {
            // Livre ao longo do eixo, salvo os limites e o motor.
            p = p - axis * dot(axis, p);
            p += axis * rb_joint_axis_impulse(j, along, along_speed, dot(axis, mass * axis), inv_dt, dt_sub);
        }
        rb_apply_impulse(b, rb, p);
        rb_apply_impulse(a, ra, -p);
        if (rb_joint_load(k, j, length(p), 0.0, dt_sub)) { return; }
    }
    if (j.kind == RB_JOINT_BALL) { return; }
    // A rotação relativa: a velocidade angular relativa e o desalinhamento (um vetor de rotação pequeno, no mundo).
    let hinge = j.kind == RB_JOINT_HINGE;
    let target_b = quat_mul(bodies[a].rot, j.rest);
    var q = quat_mul(bodies[b].rot, vec4f(-target_b.xyz, target_b.w));
    if (q.w < 0.0) { q = -q; }
    var error = 2.0 * q.xyz;
    var free = vec3f(0.0);
    if (hinge) {
        free = axis;
        error = cross(axis, quat_rotate_vec(bodies[b].rot, j.axisB.xyz));
    }
    let spin = bodies[b].omega.xyz - bodies[a].omega.xyz;
    var t = spin + RB_JOINT_BIAS * inv_dt * error;
    // A dobradiça deixa livre a rotação em volta do eixo.
    t = t - free * dot(free, t);
    var cols: array<vec3f, 3>;
    for (var e = 0u; e < 3u; e++) {
        var x = vec3f(0.0);
        x[e] = 1.0;
        cols[e] = rb_inertia_apply(a, x) + rb_inertia_apply(b, x);
    }
    let inertia = mat3x3f(cols[0], cols[1], cols[2]);
    var l = mat3_inverse(inertia) * (-t);
    l = l - free * dot(free, l);
    if (hinge) {
        // O ângulo em volta do eixo desde a pose inicial (dentro de ±π), para os limites; e o motor.
        let angle = 2.0 * atan2(dot(q.xyz, axis), q.w);
        l += axis * rb_joint_axis_impulse(j, angle, dot(spin, axis), dot(axis, inertia * axis), inv_dt, dt_sub);
    }
    rb_apply_angular(b, l);
    rb_apply_angular(a, -l);
    _ = rb_joint_load(k, j, 0.0, length(l), dt_sub);
}

/**
 * A carga da junta `k` no subpasso (spec 045, T092): soma os impulsos das passadas do subpasso (zerados no primeiro) e
 * quebra a junta quando a força (o impulso linear sobre o subpasso) ou o torque passam dos limites dela. Devolve se
 * quebrou.
 */
fn rb_joint_load(k: u32, j: JointConstraint, linear: f32, angular: f32, dt_sub: f32) -> bool {
    if (!(j.breaking.x > 0.0) && !(j.breaking.y > 0.0)) { return false; }
    // O subpasso, único entre quadros (o quadro, o passo e o subpasso), como inteiro exato em f32 (abaixo de 2²⁴; um
    // bitcast daria subnormais, que a GPU zera).
    let marker = f32(((time.frame * 64u + rb_params.step) * 64u + rb_params.substep) & 0xFFFFFFu);
    var load = rb_joints_pool[k].load;
    if (load.z != marker) { load = vec4f(0.0, 0.0, marker, 0.0); }
    load.x += linear;
    load.y += angular;
    rb_joints_pool[k].load = load;
    let over = (j.breaking.x > 0.0 && load.x > j.breaking.x * dt_sub)
        || (j.breaking.y > 0.0 && load.y > j.breaking.y * dt_sub);
    if (over) { rb_joints_pool[k].broken = 1u; }
    return over;
}

// As juntas da cor da região (`rb_params.color`), uma invocação por junta: nenhuma outra da cor toca os corpos dela.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_joints_color_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let dt = rb_params.dt_frame;
    if (dt < 1.0e-12) { return; }
    let color = rb_params.color;
    if (k >= gcr_state_read[color]) { return; }
    rb_joint_solve(gcr_order_read[gcr_state_read[2u * GC_SLOTS + color] + k], 1.0 / dt, rb_params.gravity.w);
}

// As juntas da cor de sobra, uma a uma numa invocação (Gauss-Seidel).
@compute @workgroup_size(1)
fn rb_joints_spare_main() {
    let dt = rb_params.dt_frame;
    if (dt < 1.0e-12) { return; }
    let count = min(gcr_state_read[RB_COLOR_OVERFLOW], RB_JOINT_BUDGET);
    let start = gcr_state_read[2u * GC_SLOTS + RB_COLOR_OVERFLOW];
    for (var k = 0u; k < RB_JOINT_BUDGET; k++) {
        if (k >= count) { break; }
        rb_joint_solve(gcr_order_read[start + k], 1.0 / dt, rb_params.gravity.w);
    }
}
