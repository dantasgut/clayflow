// Partículas secundárias — spray, espuma e bolhas (spec 010; Ihmsen et al. 2012). O que vale para toda origem (um
// fluido de partículas, a água ampla): os tipos, os números pseudoaleatórios determinísticos, o potencial normalizado
// e o relógio da geração. O sistema das secundárias é um corpo de partículas em pool (spec 047, T009): a partícula `i`
// do sistema fica no slot `first + i` do pool delas e do pool da vida (`ParticleLife`).
// Requer: random; time.

const DIFFUSE_SPRAY: f32 = 0.0;
const DIFFUSE_FOAM: f32 = 1.0;
const DIFFUSE_BUBBLE: f32 = 2.0;

fn diffuse_rand(a: u32, b: u32, k: u32) -> f32 {
    return random_unit(random_seed(RANDOM_STREAM_DIFFUSE, a, b * 1664525u + k * 1013904223u));
}

// Φ(I, τmin, τmax): potencial normalizado em [0, 1].
fn diffuse_clamp(i: f32, lo: f32, hi: f32) -> f32 {
    return (min(i, hi) - min(i, lo)) / max(hi - lo, 1e-9);
}

/**
 * A semente da geração do quadro: os passos da física dados (o relógio da cena) — quadros sem passo não a avançam, e a
 * trajetória das secundárias depende só dos passos dados (spec 034, FR-024).
 */
fn diffuse_frame() -> u32 {
    return time.stepCount + 1u;
}

/** O tempo simulado que o quadro avança (s): a geração é uma por quadro. */
fn diffuse_frame_dt() -> f32 {
    return f32(time.steps) * time.stepDt;
}
