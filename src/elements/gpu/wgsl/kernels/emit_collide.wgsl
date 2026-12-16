// Colisão das partículas de efeito com os colliders (spec 010; spec 047, T008), depois do passo (`emit_update`), sobre
// o pool inteiro: a partícula viva de um sistema que colide sai de dentro de cada collider (plano, caixa, esfera,
// superfície) com o material do sistema (spec 047, T028: a restituição do par acima do limiar e o atrito de Coulomb,
// combinados com o material do corpo do sólido), ou morre, pelo que o sistema declara. Só é despachado com colliders
// na cena. Os
// colliders chegam no referencial da âncora das partículas (`collider_counts.anchor`); a partícula vai a ele pela
// diferença exata de blocos e volta com o deslocamento que a colisão deu (spec 044).
// Requer: structs EffectStep, EffectParticle, ParticleRing; collider_set; contact_response_material; particle_life
// (`particle_alive`); PARTICLE_RING_COLLIDES, PARTICLE_RING_EVENTS, PARTICLE_HIT_DIE; stepClock; position_block; recursos
// `effect_step`, `effect_particles`, `particle_rings`, `particle_events`.
// O sistema com eventos (spec 047, T025) grava cada contato na metade do passo (a par ou a ímpar) do pool dos eventos
// dele; sem espaço, conta o perdido. `emit_events_reset_main` zera, no começo do passo, a metade que ele vai escrever.
// O sistema que gruda (spec 047, T029): a partícula que toca guarda o corpo dono do sólido e a posição no referencial
// dele (`particle_stick`, na arena da GPU, com a semente da vida dela); a presa vai, a cada passo, à pose do corpo, com
// a velocidade dele naquele ponto; no sólido sem corpo, fica onde tocou.

/**
 * A casca da partícula no contato (m). A varredura contínua para a partícula a menos de um limiar da superfície (o maior
 * entre um quarto da casca e 1/`COLLISION_TRAJECTORY_BUDGET` do trajeto) e tira do caminho a parte que entra no sólido:
 * o contato é estar a menos desse limiar, e o empurrão o usa (com folga), para a velocidade ser refletida ali.
 */
const EMIT_SKIN: f32 = 1.0e-4;

/** O passo global da região. */
fn emit_collide_step() -> u32 {
    return time.stepCount + effect_step.step;
}

/** Grava o evento `e` do sistema do anel `ring` na metade deste passo (ou conta o perdido). */
fn emit_event(ring: u32, e: ParticleEvent) {
    let half = emit_collide_step() & 1u;
    var k: u32;
    if (half == 0u) { k = atomicAdd(&particle_rings[ring].event_count0, 1u); }
    else { k = atomicAdd(&particle_rings[ring].event_count1, 1u); }
    let capacity = particle_rings[ring].event_capacity;
    if (k >= capacity) {
        atomicAdd(&particle_rings[ring].event_lost, 1u);
        return;
    }
    particle_events[particle_rings[ring].events_first + half * capacity + k] = e;
}

/** Zera a metade dos eventos que o sistema da região escreve neste passo (uma invocação). */
@compute @workgroup_size(1)
fn emit_events_reset_main() {
    let ring = effect_step.ring;
    if ((particle_rings[ring].flags & PARTICLE_RING_EVENTS) == 0u) { return; }
    if ((emit_collide_step() & 1u) == 0u) { atomicStore(&particle_rings[ring].event_count0, 0u); }
    else { atomicStore(&particle_rings[ring].event_count1, 0u); }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_collide_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let dt = time.stepDt;
    collider_time = time_step(effect_step.step) + dt;
    // O corpo dono do colisor na pose do fim deste passo (C18), como os solvers o veem: não a do fim do quadro.
    collider_back = time_step(time.steps) - collider_time;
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
    let sticks = particle_rings[ring].on_hit == PARTICLE_HIT_STICK;
    if (sticks) {
        let st = particle_stick[i];
        if (st.stuck == 1u && st.seed == particle_life[i].seed) {
            var at = st.local.xyz;
            var vb = vec3f(0.0);
            if (st.owner != COLLIDER_NO_OWNER) {
                let pose = collider_pose(st.owner, vec3f(0.0), vec3i(0));
                at = pose.pos + quat_rotate_vec(pose.rot, st.local.xyz);
                vb = collider_owner_velocity(st.owner, at);
            }
            q.pos = vec4f(select(q.pos.xyz + (at - before), at, same), q.pos.w);
            q.vel = vec4f(vb, q.vel.w);
            effect_particles[i] = q;
            return;
        }
    }
    // Colisão contínua desde o começo do passo (a atualização andou `v · dt`; a varredura comum, spec 046).
    var p = collision_sweep(before - v * dt, before, EMIT_SKIN);
    let reach = max(2.0 * EMIT_SKIN, 1.5 * length(v) * dt / f32(COLLISION_TRAJECTORY_BUDGET));
    let touch = contact_push_out_material(
        &p, &v, reach, particle_rings[ring].restitution,
        vec2f(particle_rings[ring].static_friction, particle_rings[ring].dynamic_friction), particle_rings[ring].combine,
    );
    // No bloco da âncora, o ponto que a colisão devolveu; noutro, o ponto da partícula mais o que ela andou.
    let pos = select(q.pos.xyz + (p - before), p, same);
    let touched = touch.touched;
    if (touched && sticks) {
        // Gruda: a posição no referencial do corpo (no do sólido sem corpo, a da âncora) e a velocidade dele.
        var local = p;
        if (touch.owner != COLLIDER_NO_OWNER) {
            let pose = collider_pose(touch.owner, vec3f(0.0), vec3i(0));
            local = quat_rotate_vec_inv(pose.rot, p - pose.pos);
        }
        particle_stick[i] = ParticleStick(vec4f(local, 0.0), touch.owner, particle_life[i].seed, 1u, 0u);
        v = collider_owner_velocity(touch.owner, p);
    }
    if (touched && (particle_rings[ring].flags & PARTICLE_RING_EVENTS) != 0u) {
        emit_event(ring, ParticleEvent(vec4f(pos, 1.0), vec4f(v, 0.0), q.block));
    }
    if (touched && particle_rings[ring].on_hit == PARTICLE_HIT_DIE) {
        particle_life[i].age = 0.0;
        particle_life[i].flags = 0u;
        return;
    }
    q.pos = vec4f(pos, q.pos.w);
    q.vel = vec4f(v, q.vel.w);
    effect_particles[i] = q;
}
