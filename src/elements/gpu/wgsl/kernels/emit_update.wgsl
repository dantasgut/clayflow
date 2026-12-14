// Um passo das partículas de um sistema de efeito (spec 009; spec 047, T008, T019, T021), sobre a faixa dele: a viva
// envelhece; a que passa da duração morre (a marca da vida); as vivas integram gravidade e campos (Euler
// semi-implícito; os campos recebem a carga do atributo `charge`), e a função do autor (`particle_update_fn`, ponto
// `particle_update`; a pronta deixa como está) vê a partícula — posição, velocidade, idade, duração, atributos — e
// devolve a velocidade, os atributos e a morte. A posição é local ao bloco da partícula (spec 044).
// Requer: structs EffectStep, EffectParticle, ParticleLife; field_point_types; field_accel (ponto); particle_update_fn
// (ponto, com o carregador do registro: `effect_step.record_slot`); particle_io (a vista, a mudança e os atributos do
// layout do sistema); particle_life (`particle_alive`); stepClock; recursos `effect_step`, `effect_particles`,
// `particle_life`; position_block.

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
    particle_attributes_set(i, change.attributes);
    q.vel = vec4f(v, 0.0);
    q.pos = vec4f(q.pos.xyz + v * dt, 1.0);
    effect_particles[i] = q;
}
