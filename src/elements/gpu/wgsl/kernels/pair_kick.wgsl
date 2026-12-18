// O meio passo da velocidade no Verlet de velocidade (spec 047, T078): v += ½·dt·a, com a aceleração do passo de forças;
// a temperatura da partícula anda junto pela taxa que os pares deram (a troca de calor, T083).
// Requer: pair (os parâmetros), pair_particles.

fn pair_kick(i: u32) {
    let half = 0.5 * pair.box_size.w;
    pair_particles[i].vel = vec4f(pair_particles[i].vel.xyz + half * pair_particles[i].acc.xyz, pair_particles[i].vel.w);
    pair_particles[i].aux.x += half * pair_particles[i].aux.y;
}
