// A torneira (spec 047, T027): uma fonte que faz nascer partículas num corpo de fluido (SPH, PBF, MPM), na reserva dele
// (o anel depois das partículas iniciais), sem sobrescrever água viva (o slot vivo não nasce e conta). A partícula é
// gravada pelo layout do pool do solver (em `vec4f`: a posição, a velocidade, a posição anterior no PBF e o bloco, que
// guarda o registro do corpo em `w`); os outros campos o solver refaz no passo. Nasce viva (a marca da vida), sem fim.
// Requer: structs EmitterParams, ParticleRing, ParticleSourceRecord, ParticleLife; emit_point_types; emit_fn (ponto);
// finite; emit_clock; emit_frame; particle_io (sem atributos: `emitted_attributes` para a função); PARTICLE_ALIVE, NONE;
// recursos `emit_params`, `particle_rings`, `particle_sources`, `fluid_target`, `fluid_target_life`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_fluid_spawn_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= emit_spawn_count()) { return; }
    let ring = particle_sources[emit_params.source_slot].ring;
    let slot = particle_rings[ring].first + particle_rings[ring].offset
        + (particle_rings[ring].head + k) % particle_rings[ring].capacity;
    if ((fluid_target_life[slot].flags & PARTICLE_ALIVE) != 0u) {
        atomicAdd(&particle_rings[ring].unborn, 1u);
        return;
    }
    let i = emit_emitted() + k;
    emitted_attributes = ParticleAttributes();
    let p = emit_fn(i, emit_time(), emit_params.seed, emit_fn_params(emit_params.record_slot));
    let ok = finite4(vec4f(p.position, p.life)) && finite4(vec4f(p.velocity, 0.0)) && p.life > 0.0;
    if (!ok) { return; }
    let f = emit_frame();
    let pos = (f.world * vec4f(p.position, 1.0)).xyz;
    let vel = (f.world * vec4f(p.velocity, 0.0)).xyz;
    let base = slot * emit_params.fluid_stride;
    fluid_target[base + emit_params.fluid_pos] = vec4f(pos, 0.0);
    fluid_target[base + emit_params.fluid_vel] = vec4f(vel, 0.0);
    if (emit_params.fluid_pos_old != NONE) { fluid_target[base + emit_params.fluid_pos_old] = vec4f(pos, 0.0); }
    if (emit_params.fluid_block != NONE) {
        let b = bitcast<vec4i>(fluid_target[base + emit_params.fluid_block]);
        fluid_target[base + emit_params.fluid_block] = bitcast<vec4f>(vec4i(f.block, b.w));
    }
    fluid_target_life[slot] = ParticleLife(0.0, 0.0, i, PARTICLE_ALIVE);
}
