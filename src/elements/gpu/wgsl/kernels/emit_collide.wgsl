// Colisão das partículas de efeito com os colliders (spec 010; spec 047, T008), depois do passo (`emit_update`), sobre
// o pool inteiro: a partícula viva de um sistema que colide sai de dentro de cada collider (plano, caixa, esfera,
// superfície) e a velocidade normal entrante é refletida com restituição. Só é despachado com colliders na cena. Os
// colliders chegam no referencial da âncora das partículas (`collider_counts.anchor`); a partícula vai a ele pela
// diferença exata de blocos e volta com o deslocamento que a colisão deu (spec 044).
// Requer: structs EffectStep, EffectParticle, ParticleRing; collider_set; particle_life (`particle_alive`);
// PARTICLE_RING_COLLIDES; stepClock; position_block; recursos `effect_step`, `effect_particles`, `particle_rings`.

const EMIT_RESTITUTION: f32 = 0.3;

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_collide_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let dt = time.stepDt;
    collider_time = time_step(effect_step.step) + dt;
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= effect_step.count) { return; }
    let i = effect_step.first + k;
    if (!particle_alive(i)) { return; }
    var q = effect_particles[i];
    if ((particle_rings[u32(q.block.w)].flags & PARTICLE_RING_COLLIDES) == 0u) { return; }
    let same = all(q.block.xyz == collider_counts.anchor.xyz);
    let before = relative_point(q.block.xyz, q.pos.xyz, collider_counts.anchor.xyz, vec3f(0.0));
    var v = q.vel.xyz;
    // Colisão contínua desde o começo do passo (a atualização andou `v · dt`; a varredura comum, spec 046).
    var p = collision_sweep(before - v * dt, before, 0.0);
    contact_push_out(&p, &v, 0.0, EMIT_RESTITUTION);
    // No bloco da âncora, o ponto que a colisão devolveu; noutro, o ponto da partícula mais o que ela andou.
    q.pos = vec4f(select(q.pos.xyz + (p - before), p, same), q.pos.w);
    q.vel = vec4f(v, q.vel.w);
    effect_particles[i] = q;
}
