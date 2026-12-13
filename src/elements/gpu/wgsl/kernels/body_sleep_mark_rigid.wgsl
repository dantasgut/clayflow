// O sono dos corpos rígidos no canal `BodySleep` (spec 045, T047): a ilha do solver decide a cada passo (o tempo parado
// em `_rb_pad.x`, com o limiar e o tempo dos corpos de partículas, e o pedido do autor atendido em `sleep_served`); esta
// passada copia o estado de cada corpo dinâmico para a fatia atual, no slot do registro dele — a mesma marca de todo
// corpo. A decisão do estágio (`body_sleep.wgsl`) pula esses registros. Ver `island_label.wgsl`.
// Requer: WORKGROUP_SIZE, body_sleep_params, body_sleep, pool_live, sleep_bodies, sleep_live.

@compute @workgroup_size(WORKGROUP_SIZE)
fn body_sleep_mark_rigid_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= body_sleep_params.particles || !pool_live(sleep_live[i >> 5u], i)) { return; }
    let b = sleep_bodies[i];
    if (b.pos.w == 0.0) { return; }
    body_sleep[b.body_record] = BodySleep(b._rb_pad.x, select(0u, 1u, b.vel.w > 0.5), b.sleep_served, 0u);
}
