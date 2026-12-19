// O termostato de Langevin no passo de Verlet (spec 047, T080; o passo O do esquema BAOAB — Leimkuhler e Matthews,
// 2013): a velocidade perde a fração do atrito no passo e ganha um sorteio gaussiano de variância (1 − c²)·k_B·T/m,
// com c = e^(−γ·dt) — a distribuição de Maxwell–Boltzmann à temperatura alvo é a que o passo conserva. O sorteio é o do
// motor (`random`), pelo índice da partícula e pelo passo; as gaussianas saem de pares de uniformes (Box–Muller).
// Requer: pair (os parâmetros), random, constants.

/** Três gaussianas de média 0 e variância 1 para a partícula `i` no passo `step`. */
fn pair_gaussians(i: u32, step: u32) -> vec3f {
    var state = random_seed(RANDOM_STREAM_THERMOSTAT, i, step);
    // 1 − u fica em (0, 1]: o logaritmo é finito.
    let u = vec4f(
        1.0 - random_unit(random_next(&state)),
        random_unit(random_next(&state)),
        1.0 - random_unit(random_next(&state)),
        random_unit(random_next(&state)),
    );
    let a = sqrt(-2.0 * log(u.x));
    let b = sqrt(-2.0 * log(u.z));
    return vec3f(a * cos(TAU * u.y), a * sin(TAU * u.y), b * cos(TAU * u.w));
}

/** A velocidade `v` da partícula `i` de massa `mass` depois do atrito e do sorteio do passo `step`. */
fn pair_thermostat(v: vec3f, mass: f32, i: u32, step: u32) -> vec3f {
    let c = pair.thermo.x;
    return c * v + sqrt((1.0 - c * c) * pair.thermo.y / mass) * pair_gaussians(i, step);
}
