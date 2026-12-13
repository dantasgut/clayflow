// A integração do solver de corpos rígidos (spec 004; spec 046, R10). O passo é dividido em subpassos; em cada um a
// velocidade recebe a gravidade, os campos, o termo giroscópico e o amortecimento, as restrições são resolvidas, e a
// posição anda com a velocidade que saiu delas — os contatos são procurados uma vez, no começo do passo, e seguem a
// posição pelos pontos presos a cada corpo.
// Campos de força (spec 009): os campos prontos (pool `FieldBuiltinRecord`) e as funções `field` (pool da forma de cada
// uma, spec 031), ligados pela C2 (ponto `field`).

// O começo do passo: a pose em que os contatos são procurados (a tabela de formas e a fase estreita a leem em
// `pos_pred`/`rot_pred`) é a pose atual do corpo.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_predict_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= rb_params.body_count) { return; }
    let kinematic = rb_kinematic(i);
    if (bodies[i].pos.w == 0.0 && !kinematic) { return; }  // fixo — ignora
    bodies[i].pos_pred = vec4f(bodies[i].pos.xyz, bodies[i].pos_pred.w);
    bodies[i].rot_pred = bodies[i].rot;
    // O cinemático (spec 045, T049): a velocidade do passo que o leva ao alvo no fim do quadro (o tempo que falta: os
    // passos que restam), linear e angular; ele anda com ela e não recebe impulso (massa zero no solver).
    if (kinematic) {
        let aim = rb_kinematic_targets[bodies[i].control];
        let remaining = f32(max(time.steps, rb_params.step + 1u) - rb_params.step) * time.stepDt;
        if (remaining > 1e-9) {
            let goal = relative_point(aim.block.xyz, aim.position.xyz, bodies[i].block.xyz, vec3f(0.0));
            var dq = quat_mul(aim.rotation, vec4f(-bodies[i].rot.xyz, bodies[i].rot.w));
            dq = select(dq, -dq, dq.w < 0.0);
            let s = length(dq.xyz);
            let angle = 2.0 * atan2(s, dq.w);
            let axis = select(vec3f(0.0), dq.xyz / s, s > 1e-9);
            bodies[i].vel = vec4f((goal - bodies[i].pos.xyz) / remaining, 0.0);
            bodies[i].omega = vec4f(axis * angle / remaining, bodies[i].omega.w);
        }
    }
    // O deslocamento do passo recomeça; em `w`, o tempo do fim do passo (a fase estreita escolhe por ele a cópia da
    // superfície animada do passo — a mesma em qualquer taxa de quadros).
    bodies[i].step_shift = vec4f(0.0, 0.0, 0.0, time_step(rb_params.step) + time.stepDt);
}

// A velocidade de um subpasso (`gravity.w` = a duração dele) nos corpos dinâmicos acordados: a gravidade; os campos
// no centro de massa (spec 009; sem torque), só quando não são zero; o termo giroscópico, nos eixos principais de
// inércia; e o amortecimento do corpo (por segundo: `mat_props.z` linear, `.w` angular), exponencial.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_apply_gravity_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= rb_params.body_count) { return; }
    if (bodies[i].pos.w == 0.0 || bodies[i].vel.w > 0.5) { return; }
    let h = rb_params.gravity.w;
    let v_in = bodies[i].vel.xyz;
    var vel = v_in + rb_params.gravity.xyz * h;
    let body = FieldBody(bodies[i].pos.w, rb_params.field_density, 0.0, 0.0);
    // Os campos no mundo (spec 044: a posição absoluta em f32).
    let field = field_accel(WorldPoint(bodies[i].block.xyz, bodies[i].pos.xyz), v_in, rb_field_time(), body);
    if (any(field != vec3f(0.0))) { vel += field * h; }

    // Correção giroscópica: I (não invertido) = 1 / I_inv nos eixos válidos, nos eixos principais de inércia do corpo.
    let I_inv = bodies[i].I_inv.xyz;
    let I_safe = select(vec3f(1e6), 1.0 / I_inv, I_inv > vec3f(1e-12));
    let frame = rigid_inertia_frame(bodies[i].rot, bodies[i].inertia_axes.xyz);
    let omega = quat_rotate_vec(frame, gyroscopic_correction(quat_rotate_vec_inv(frame, bodies[i].omega.xyz), I_safe, h));

    bodies[i].vel = vec4f(vel * exp(-bodies[i].mat_props.z * h), bodies[i].vel.w);
    bodies[i].omega = vec4f(omega * exp(-bodies[i].mat_props.w * h), bodies[i].omega.w);
}

// A posição de um subpasso: anda com a velocidade que saiu das restrições. O bloco só muda no fechamento do passo, e a
// pose do começo do passo (`pos_pred`) fica até lá.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_integrate_position_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= rb_params.body_count) { return; }
    // O corpo que dorme também anda com a velocidade que os contatos lhe deram no subpasso: a separação dos contatos
    // dele sai da pose, e o fechamento do passo decide se ele acorda. O cinemático anda com a dele (spec 045, T049).
    if (bodies[i].pos.w == 0.0 && !rb_kinematic(i)) { return; }
    let h = rb_params.gravity.w;
    // O deslocamento soma em `step_shift` (números pequenos, sem perda); a posição é a do começo do passo mais ele.
    let shift = bodies[i].step_shift.xyz + bodies[i].vel.xyz * h;
    bodies[i].step_shift = vec4f(shift, bodies[i].step_shift.w);
    bodies[i].pos = vec4f(bodies[i].pos_pred.xyz + shift, bodies[i].pos.w);
    bodies[i].rot = quat_normalize(quat_integrate(bodies[i].rot, bodies[i].omega.xyz, h));
}

// O corpo `i` é cinemático (spec 045, T049; a marca no quarto componente do centro de massa, `BODY_FLAG.kinematic`)?
fn rb_kinematic(i: u32) -> bool {
    return (u32(bodies[i].com.w) & 2u) != 0u;
}
