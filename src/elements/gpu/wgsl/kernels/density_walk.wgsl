// O caminhante de Metropolis das partículas de um sistema de efeito (spec 047, T102): cada partícula viva dá
// `effect_step.walk.y` passos por passo da física — sorteia um ponto vizinho (num cubo de meio lado
// `effect_step.walk.x` em volta dela) e vai para ele com a probabilidade da razão das densidades |ψ|² do campo do
// sistema (`density_field_fn`, ponto `density_field`); no regime, as partículas se distribuem como a densidade, e
// seguem o campo que muda no tempo. A fase de ψ onde a partícula ficou vai na cor dela (`effect_step.walk.z` ≠ 0): na
// do registro e no atributo `color`, se o sistema o tem. Roda depois do passo comum das partículas (idade, campos).
// Requer: structs EffectStep, EffectParticle, ParticleLife; density_field_point_types; density_field_fn (ponto, com o
// carregador do registro: `effect_step.field_slot`); particle_io (`particle_color_set`); particle_life
// (`particle_alive`); stepClock; random; RANDOM_STREAM_WALK; recursos `effect_step`, `effect_particles`,
// `particle_life`; position_block.

/** Os passos do caminhante por passo da física no máximo (o orçamento do laço). */
const DENSITY_WALK_STEPS: u32 = 64u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn density_walk_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= effect_step.count) { return; }
    let i = effect_step.first + k;
    if (!particle_alive(i)) { return; }
    var q = effect_particles[i];
    let t = time_step(effect_step.step) + time.stepDt;
    let data = density_field_fn_params(effect_step.field_slot);
    // O ponto a partir do centro da amostragem (no mundo).
    let start = relative_point(q.block.xyz, q.pos.xyz, vec3i(0), vec3f(0.0)) - effect_step.walk_center.xyz;
    var x = start;
    var psi = density_field_fn(x, t, data);
    var density = density_field_density(psi);
    // Um sorteio por partícula e por passo da física: o lugar dela no pool e o instante.
    var state = random_seed(RANDOM_STREAM_WALK, i, bitcast<u32>(t));
    let reach = effect_step.walk.x;
    let steps = min(u32(effect_step.walk.y), DENSITY_WALK_STEPS);
    for (var s = 0u; s < steps; s++) {
        let jump = vec3f(
            random_unit(random_next(&state)),
            random_unit(random_next(&state)),
            random_unit(random_next(&state)),
        );
        let y = x + reach * (2.0 * jump - vec3f(1.0));
        let there = density_field_fn(y, t, data);
        let other = density_field_density(there);
        // Aceita com a probabilidade min(1, |ψ'|²/|ψ|²); o valor não finito do campo é recusado.
        if (other >= density * random_unit(random_next(&state)) && other < 3.0e38) {
            x = y;
            psi = there;
            density = other;
        }
    }
    q.pos = vec4f(q.pos.xyz + (x - start), 1.0);
    if (effect_step.walk.z != 0.0) {
        q.color = density_field_phase_color(psi);
        particle_attributes_set(i, particle_color_set(particle_attributes_get(i), q.color));
    }
    effect_particles[i] = q;
}
