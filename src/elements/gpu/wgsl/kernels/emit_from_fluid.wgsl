// As fontes com origem num fluido (spec 047, C33), sobre a faixa do corpo de fluido (lido pelo layout do pool dele, em
// `vec4f`), nascendo no anel do sistema alvo pela passagem (`emit_handoff_slot`) e pela política dele:
// - `emit_fluid_sub_main`: o subemissor — cada partícula viva do fluido faz nascer as que o relógio dela pede (a taxa
//   por passo `shape_s.x`, a fase pela semente dela), da posição dela, com a fração `event_inherit` da velocidade dela
//   mais o espalhamento `event_spread`;
// - `emit_fluid_exit_main`: a saída — cada gota que saiu do domínio aberto neste passo (o registro `FluidExit` gravado
//   pelo passe de retirada do solver) faz nascer `per_event` partículas onde saiu, com a fração da velocidade de saída
//   mais o espalhamento.
// Requer: emit_store (`emit_handoff_slot`); emit_clock (`emit_global_step`); emit_point_types; sampling; particle_io;
// structs EmitterParams, EffectParticle, ParticleRing, ParticleSourceRecord, ParticleLife, FluidExit; PARTICLE_ALIVE,
// NONE; recursos `emit_params`, `effect_particles`, `particle_life`, `particle_rings`, `particle_sources`,
// `fluid_origin`, `fluid_origin_life`, `fluid_origin_exits`.

/** Faz nascer uma partícula no anel `ring`, em `pos` (local ao bloco `block`) com a velocidade `vel`. */
fn emit_from_fluid_store(ring: u32, idx: u32, pos: vec3f, vel: vec3f, block: vec3i) {
    let slot = emit_handoff_slot(ring);
    if (slot == NONE) { return; }
    var q: EffectParticle;
    q.pos = vec4f(pos, 1.0);
    q.vel = vec4f(vel, 0.0);
    q.color = vec4f(1.0);
    q.block = vec4i(block, i32(ring));
    effect_particles[slot] = q;
    particle_life[slot] = ParticleLife(0.0, emit_params.lifetime, idx, PARTICLE_ALIVE);
    emitted_attributes = ParticleAttributes();
    particle_attributes_born(slot, q.color);
}

/** O espalhamento sorteado da `j`-ésima nascida da partícula `k` de origem neste passo. */
fn emit_from_fluid_spread(k: u32, j: u32) -> vec3f {
    let idx = emit_global_step() * 65536u + k * 8u + j;
    return sample_sphere(vec2f(emit_rand(idx, emit_params.seed, 0u), emit_rand(idx, emit_params.seed, 1u))).xzy
        * emit_params.event_spread;
}

/** O bloco da partícula `s` do fluido (sem o campo, o bloco 0). */
fn emit_fluid_block(s: u32) -> vec3i {
    if (emit_params.fluid_block == NONE) { return vec3i(0); }
    return bitcast<vec4i>(fluid_origin[s * emit_params.fluid_stride + emit_params.fluid_block]).xyz;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_fluid_sub_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= emit_params.src_count) { return; }
    let s = emit_params.src_first + k;
    if ((fluid_origin_life[s].flags & PARTICLE_ALIVE) == 0u) { return; }
    let per_step = emit_params.shape_s.x;
    let phase = random_unit(hash3(vec3u(fluid_origin_life[s].seed, emit_params.seed, 7u)));
    let g = f32(emit_global_step());
    let n = u32(floor((g + 1.0) * per_step + phase) - floor(g * per_step + phase));
    if (n == 0u) { return; }
    let ring = particle_sources[emit_params.source_slot].ring;
    let base = s * emit_params.fluid_stride;
    let pos = fluid_origin[base + emit_params.fluid_pos].xyz;
    let vel = fluid_origin[base + emit_params.fluid_vel].xyz;
    let block = emit_fluid_block(s);
    for (var j = 0u; j < n && j < 8u; j++) {
        let idx = emit_global_step() * 65536u + k * 8u + j;
        emit_from_fluid_store(ring, idx, pos, vel * emit_params.event_inherit + emit_from_fluid_spread(k, j), block);
    }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_fluid_exit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= emit_params.src_count) { return; }
    let e = fluid_origin_exits[emit_params.src_first + k];
    if (e.pos.w == 0.0 || e.step != emit_global_step()) { return; }
    let ring = particle_sources[emit_params.source_slot].ring;
    for (var j = 0u; j < emit_params.per_event && j < 8u; j++) {
        let idx = emit_global_step() * 65536u + k * 8u + j;
        emit_from_fluid_store(
            ring, idx, e.pos.xyz, e.vel.xyz * emit_params.event_inherit + emit_from_fluid_spread(k, j), e.block.xyz,
        );
    }
}
