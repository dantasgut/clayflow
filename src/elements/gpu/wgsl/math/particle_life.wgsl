// A vida de uma partícula de um sistema de partículas (spec 047, R2, T004): a CPU marca a faixa do corpo no conjunto de
// vivos do pool (`{{LIVE}}`, um bit por slot); dentro da faixa, a GPU decide quem está vivo pela marca da vida
// (`{{LIFE}}`, o pool paralelo `ParticleLife`). O teste de vida compõe as duas. Quem usa troca `{{P}}` (o prefixo),
// `{{LIVE}}` e `{{LIFE}}`. As marcas (`PARTICLE_ALIVE`, `PARTICLE_RETIRED`) são constantes comuns (`PARTICLE_LIFE_FLAG`).

/** A partícula do slot `i` está viva: a faixa do corpo (CPU) e a marca dela (GPU). */
fn {{P}}_alive(i: u32) -> bool {
    return pool_live({{LIVE}}[i >> 5u], i) && ({{LIFE}}[i].flags & PARTICLE_ALIVE) != 0u;
}

/** A partícula do slot `i` foi retirada (saiu do domínio aberto, ou a gota virou película). */
fn {{P}}_retired(i: u32) -> bool {
    return ({{LIFE}}[i].flags & PARTICLE_RETIRED) != 0u;
}

/** Retira a partícula do slot `i`: deixa de estar viva e fica marcada como retirada (até alguém a devolver). */
fn {{P}}_retire(i: u32) {
    {{LIFE}}[i].flags = ({{LIFE}}[i].flags & ~PARTICLE_ALIVE) | PARTICLE_RETIRED;
}

/** Devolve a partícula retirada do slot `i` à vida. */
fn {{P}}_revive(i: u32) {
    {{LIFE}}[i].flags = ({{LIFE}}[i].flags & ~PARTICLE_RETIRED) | PARTICLE_ALIVE;
}
