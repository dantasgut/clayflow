// Criação de partículas de um emissor num passo (spec 009): cada invocação cria uma partícula no anel — slot
// (head + k) mod capacidade, índice global emitted + k — pela função `emit_fn` (pronta: a forma do emissor). Partícula
// com valor não finito não é criada (o slot fica morto).
// Requer: structs EmitterParams, ComputeParticle; emit_point_types; emit_fn (ponto, com o carregador do registro da
// função: `emit_params.record_slot` no pool da forma dela); finite; emit_frame; recursos `emit_params`, `emit_particles`.
// A função devolve a partícula no espaço do objeto do emissor; ela nasce no mundo pela matriz da entidade, no bloco dela
// (spec 044, `emit_frame.wgsl`).

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_spawn_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // Quantas nascem neste passo, onde no anel e o índice global delas: pelo relógio da cena (`emit_clock.wgsl`).
    if (k >= emit_spawn_count()) { return; }
    let slot = (emit_head() + k) % emit_params.capacity;
    let data = emit_fn_params(emit_params.record_slot);
    let p = emit_fn(emit_emitted() + k, emit_time(), emit_params.seed, data);
    var q: ComputeParticle;
    let ok = finite4(vec4f(p.position, p.life)) && finite4(vec4f(p.velocity, 0.0))
        && finite4(p.color) && p.life > 0.0;
    let f = emit_frame();
    q.position = vec4f((f.world * vec4f(p.position, 1.0)).xyz, 1.0);
    q.velocity = vec4f((f.world * vec4f(p.velocity, 0.0)).xyz, 0.0);
    q.block = vec4i(f.block, 0);
    q.ageAndLife = vec4f(0.0, select(0.0, p.life, ok), 0.0, 0.0);
    q.params = p.color;
    emit_particles[slot] = q;
}
