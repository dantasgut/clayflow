// O fechamento do passo do solver de corpos rígidos (spec 004; spec 046, R9, R10 e R12): o corte do passo do corpo
// rápido no tempo de impacto, o sono da ilha, a mudança de bloco e a pose em que o resto do quadro lê o corpo. A posição já andou a cada subpasso (`rb_integrate_position_main`).

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_lcp_commit_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= rb_params.body_count) { return; }
    // O cinemático (spec 045, T049; a marca no centro de massa) fecha o passo como os outros, sem corte nem sono.
    let kinematic = (u32(bodies[i].com.w) & 2u) != 0u;
    if (bodies[i].pos.w == 0.0 && !kinematic) { return; }  // fixo — ignora

    let dt = rb_params.dt_frame;
    if (dt < 1e-12) { return; }
    var vel = bodies[i].vel.xyz;
    var omega = bodies[i].omega.xyz;

    // O corpo rápido que tocou algo no caminho (`rb_toi.wgsl`): o passo dele é cortado no tempo do toque — a pose sai do
    // mesmo caminho (o centro em linha reta, a rotação pelo giro do passo), e a velocidade fica para o passo seguinte,
    // em que o contato está ao alcance do solve.
    let cut = select(rb_toi_read[i], 0u, kinematic);
    if (cut != 0u) {
        let t = 1.0 - bitcast<f32>(cut);
        bodies[i].pos = vec4f(bodies[i].pos_pred.xyz + bodies[i].step_shift.xyz * t, bodies[i].pos.w);
        bodies[i].rot = quat_mul(quat_from_rotation(omega * dt * t), bodies[i].rot_pred);
    }

    // O sono é da ilha inteira (`island_label.wgsl`): o corpo dorme se nenhum corpo da ilha dele a manteve acordada.
    let is_sleeping = !kinematic && rb_island_awake_read[rb_island_label_read[i]] == 0u;
    if (is_sleeping) {
        vel = vec3f(0.0);
        omega = vec3f(0.0);
    }

    // A parte local que passa de meio bloco muda de bloco (spec 044): a subtração de múltiplos de `BLOCK_SIZE` é exata.
    var pos = bodies[i].pos.xyz;
    let shift = vec3i(floor(pos / BLOCK_SIZE + 0.5));
    if (any(shift != vec3i(0))) {
        pos = pos - vec3f(shift) * BLOCK_SIZE;
        bodies[i].block = vec4i(bodies[i].block.xyz + shift, 0);
    }

    bodies[i].vel      = vec4f(vel, select(0.0, 1.0, is_sleeping));
    bodies[i].omega    = vec4f(omega, bodies[i].omega.w);
    bodies[i].pos      = vec4f(pos, bodies[i].pos.w);
    // A pose que o resto do quadro lê (a tabela de formas dos outros solvers, a publicação).
    bodies[i].pos_pred = vec4f(pos, bodies[i].pos_pred.w);
    bodies[i].rot_pred = bodies[i].rot;
}
