// Um passo das partículas de um sistema de efeito (spec 009; spec 047, T008, T019, T021), sobre a faixa dele: a viva
// envelhece; a que passa da duração morre (a marca da vida); as vivas integram gravidade e campos (Euler
// semi-implícito; os campos recebem a carga do atributo `charge`), e a função do autor (`particle_update_fn`, ponto
// `particle_update`; a pronta deixa como está) vê a partícula — posição, velocidade, idade, duração, atributos — e
// devolve a velocidade, os atributos e a morte. A posição é local ao bloco da partícula (spec 044). A partícula que
// sai da região do sistema morre — ou passa ao sistema que a recebe (o mesmo layout de atributos), com a vida que lhe
// restava, no anel dele pela política dele (T021); `emit_handoff_main` soma depois a passagem à cabeça desse anel.
// Requer: structs EffectStep, EffectParticle, ParticleLife; field_point_types; field_accel (ponto); particle_update_fn
// (ponto, com o carregador do registro: `effect_step.record_slot`); particle_io (a vista, a mudança e os atributos do
// layout do sistema); particle_life (`particle_alive`); stepClock; recursos `effect_step`, `effect_particles`,
// `particle_life`, `particle_rings`; position_block; PARTICLE_ALIVE, PARTICLE_RING_WAIT, NONE.

/** Passa a partícula `q` (com a vida `remaining` e os atributos `a`) ao sistema do anel `t` (spec 047, T021). */
fn particle_handoff(t: u32, q: EffectParticle, remaining: f32, seed: u32, a: ParticleAttributes) {
    let capacity = particle_rings[t].capacity;
    let n = atomicAdd(&particle_rings[t].handoff, 1u);
    let slot = particle_rings[t].first + particle_rings[t].offset + (particle_rings[t].head + n) % capacity;
    if (particle_alive(slot)) {
        if (particle_rings[t].policy == PARTICLE_RING_WAIT) {
            atomicAdd(&particle_rings[t].unborn, 1u);
            return;
        }
        atomicAdd(&particle_rings[t].replaced, 1u);
    }
    var o = q;
    o.block.w = i32(t);
    effect_particles[slot] = o;
    particle_life[slot] = ParticleLife(0.0, remaining, seed, PARTICLE_ALIVE);
    particle_attributes_set(slot, a);
}

/** A cabeça do anel do sistema depois das passagens do passo (uma invocação). */
@compute @workgroup_size(1)
fn emit_handoff_main() {
    let ring = effect_step.ring;
    let n = atomicExchange(&particle_rings[ring].handoff, 0u);
    particle_rings[ring].head = (particle_rings[ring].head + n) % particle_rings[ring].capacity;
    particle_rings[ring].received += n;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_update_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= effect_step.count) { return; }
    let i = effect_step.first + k;
    if (!particle_alive(i)) { return; }
    let dt = time.stepDt;
    let age = particle_life[i].age + dt;
    let duration = particle_life[i].duration;
    if (duration > 0.0 && age >= duration) {
        particle_life[i].age = 0.0;
        particle_life[i].flags = 0u;
        return;
    }
    particle_life[i].age = age;
    var q = effect_particles[i];
    let t = time_step(effect_step.step) + dt;
    var attributes = particle_attributes_get(i);
    var v = q.vel.xyz + effect_step.gravity * dt;
    let field = field_accel(
        WorldPoint(q.block.xyz, q.pos.xyz), q.vel.xyz, t, FieldBody(1.0, 0.0, 0.0, particle_charge(attributes)),
    );
    if (any(field != vec3f(0.0))) { v += field * dt; }
    let view = ParticleView(i, q.pos.xyz, q.block.xyz, v, age, duration, attributes);
    let change = particle_update_fn(view, particle_update_fn_params(effect_step.record_slot));
    if (change.kill != 0u) {
        particle_life[i].age = 0.0;
        particle_life[i].flags = 0u;
        return;
    }
    v = change.velocity;
    q.vel = vec4f(v, 0.0);
    q.pos = vec4f(q.pos.xyz + v * dt, 1.0);
    // A região do sistema: quem sai morre, ou passa ao sistema que a recebe.
    if (effect_step.region_min.w > 0.0) {
        let r = relative_point(q.block.xyz, q.pos.xyz, effect_step.region_block.xyz, vec3f(0.0));
        if (any(r < effect_step.region_min.xyz) || any(r > effect_step.region_max.xyz)) {
            if (effect_step.exit_ring != NONE) {
                particle_handoff(
                    effect_step.exit_ring, q, max(duration - age, 0.0), particle_life[i].seed, change.attributes,
                );
            }
            particle_life[i].age = 0.0;
            particle_life[i].flags = 0u;
            return;
        }
    }
    particle_attributes_set(i, change.attributes);
    effect_particles[i] = q;
}
