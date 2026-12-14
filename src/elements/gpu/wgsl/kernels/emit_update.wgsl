// Um passo das partículas de efeito (spec 009; spec 047, T008), sobre o pool inteiro: a viva envelhece; a que passa da
// duração morre (a marca da vida); as vivas integram gravidade e campos (Euler semi-implícito). A posição é local ao
// bloco da partícula (spec 044).
// Requer: structs EffectStep, EffectParticle, ParticleLife; field_point_types; field_accel (ponto); particle_life
// (`particle_alive`); stepClock; recursos `effect_step`, `effect_particles`, `particle_life`; position_block (os
// registros dos campos vêm do `field_builtin` e dos módulos das funções).

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_update_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= effect_step.count || !particle_alive(i)) { return; }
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
    var v = q.vel.xyz + effect_step.gravity * dt;
    let field = field_accel(WorldPoint(q.block.xyz, q.pos.xyz), q.vel.xyz, t, FieldBody(1.0, 0.0, 0.0, 0.0));
    if (any(field != vec3f(0.0))) { v += field * dt; }
    q.vel = vec4f(v, 0.0);
    q.pos = vec4f(q.pos.xyz + v * dt, 1.0);
    effect_particles[i] = q;
}
