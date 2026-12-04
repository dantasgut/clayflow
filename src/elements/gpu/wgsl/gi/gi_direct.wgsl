// Luz direta no ponto atingido por um raio das sondas (spec 033, R2): a do módulo comum da estrutura de raios
// (`ray_direct`) pelos slots usados do pool de luzes (`gi.counts.x`), mais o hash e a luminância dos raios da GI. O
// raio de uma sonda é um entre as centenas que ela soma ao longo dos quadros: uma fonte escolhida por raio, num ponto
// sorteado dela (a fração 0 do pixel). `reach`: a parte do raio quando a origem dele junta os pontos de luz refletida
// (`ray_light_response`).
// Requer: gi, ray_direct.

fn gi_direct(c: Closure, p: vec3f, n: vec3f, v: vec3f, seed: u32, reach: vec2f) -> vec3f {
    return ray_direct(c, p, n, v, gi.counts.x, seed, 0.0, reach);
}
