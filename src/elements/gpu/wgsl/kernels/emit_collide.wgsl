// Colisão das partículas de efeito com os colliders (spec 010; spec 047, T008), depois do passo (`emit_update`), sobre
// o pool inteiro: a partícula viva de um sistema que colide sai de dentro de cada collider (plano, caixa, esfera,
// superfície) com o material do sistema (spec 047, T028: a restituição do par acima do limiar e o atrito de Coulomb,
// combinados com o material do corpo do sólido), ou morre, pelo que o sistema declara. Só é despachado com colliders
// na cena. Os
// colliders chegam no referencial da âncora das partículas (`collider_counts.anchor`); a partícula vai a ele pela
// diferença exata de blocos e volta com o deslocamento que a colisão deu (spec 044).
// Requer: structs EffectStep, EffectParticle, ParticleRing; collider_set; contact_response_material; particle_life
// (`particle_alive`); PARTICLE_RING_COLLIDES, PARTICLE_HIT_DIE; stepClock; position_block; recursos `effect_step`,
// `effect_particles`, `particle_rings`.

/**
 * A casca da partícula no contato (m). A varredura contínua para a partícula a menos de um limiar da superfície (o maior
 * entre um quarto da casca e 1/`COLLISION_TRAJECTORY_BUDGET` do trajeto) e tira do caminho a parte que entra no sólido:
 * o contato é estar a menos desse limiar, e o empurrão o usa (com folga), para a velocidade ser refletida ali.
 */
const EMIT_SKIN: f32 = 1.0e-4;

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
    let ring = u32(q.block.w);
    if ((particle_rings[ring].flags & PARTICLE_RING_COLLIDES) == 0u) { return; }
    let same = all(q.block.xyz == collider_counts.anchor.xyz);
    let before = relative_point(q.block.xyz, q.pos.xyz, collider_counts.anchor.xyz, vec3f(0.0));
    var v = q.vel.xyz;
    // Colisão contínua desde o começo do passo (a atualização andou `v · dt`; a varredura comum, spec 046).
    var p = collision_sweep(before - v * dt, before, EMIT_SKIN);
    let reach = max(2.0 * EMIT_SKIN, 1.5 * length(v) * dt / f32(COLLISION_TRAJECTORY_BUDGET));
    let touched = contact_push_out_material(
        &p, &v, reach, particle_rings[ring].restitution,
        vec2f(particle_rings[ring].static_friction, particle_rings[ring].dynamic_friction), particle_rings[ring].combine,
    );
    if (touched && particle_rings[ring].on_hit == PARTICLE_HIT_DIE) {
        particle_life[i].age = 0.0;
        particle_life[i].flags = 0u;
        return;
    }
    // No bloco da âncora, o ponto que a colisão devolveu; noutro, o ponto da partícula mais o que ela andou.
    q.pos = vec4f(select(q.pos.xyz + (p - before), p, same), q.pos.w);
    q.vel = vec4f(v, q.vel.w);
    effect_particles[i] = q;
}
