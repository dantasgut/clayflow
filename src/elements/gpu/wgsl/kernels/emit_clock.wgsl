// A contagem das partículas de uma fonte pelo relógio da cena (spec 042: nada na CPU por quadro; nenhum estado de
// simulação guardado na CPU). A taxa por passo (`rate × stepDt`) vem em ponto fixo — a parte inteira `rate_whole` e a
// fração `rate_fraction` / 2³² — e a base da fonte (escrita por evento) diz onde ela estava no passo global
// `base_step`: o total emitido (`base_emitted`) e a fração acumulada (`base_acc` / 2³²). No passo
// global g, com m = g − base_step passos dados desde a base, as partículas devidas até ali são
// T(m) = m · rate_whole + ⌊(m · rate_fraction + base_acc) / 2³²⌋ — a mesma sequência em qualquer taxa de quadros.
// Com a taxa por passo ≥ a capacidade, cada passo cria a capacidade inteira. O anel (a cabeça) é do sistema, na GPU
// (`ParticleRing`, spec 047).
// A rajada (spec 047, T026): `burst_count` partículas a mais no passo global `burst_step`; o índice global das seguintes
// continua depois dela.
// Requer: time, time_step, emit_params, NONE.

/** A metade alta do produto de dois u32. */
fn emit_mulhi(a: u32, b: u32) -> u32 {
    let a0 = a & 0xFFFFu;
    let a1 = a >> 16u;
    let b0 = b & 0xFFFFu;
    let b1 = b >> 16u;
    let p00 = a0 * b0;
    let p01 = a0 * b1;
    let p10 = a1 * b0;
    let mid = (p00 >> 16u) + (p01 & 0xFFFFu) + (p10 & 0xFFFFu);
    return a1 * b1 + (p01 >> 16u) + (p10 >> 16u) + (mid >> 16u);
}

/** Passos dados desde a base do emissor, antes do passo desta região. */
fn emit_steps() -> u32 {
    return time.stepCount + emit_params.step - emit_params.base_step;
}

/** Partículas devidas nos `m` primeiros passos desde a base. */
fn emit_total(m: u32) -> u32 {
    let lo = m * emit_params.rate_fraction;
    let sum = lo + emit_params.base_acc;
    return m * emit_params.rate_whole + emit_mulhi(m, emit_params.rate_fraction) + select(0u, 1u, sum < lo);
}

/** A taxa por passo enche o anel: cada passo cria a capacidade inteira. */
fn emit_saturated() -> bool {
    return emit_params.rate_whole >= emit_params.capacity;
}

/** O passo global desta região. */
fn emit_global_step() -> u32 {
    return time.stepCount + emit_params.step;
}

/** A rajada da fonte nasce neste passo (spec 047, T026). */
fn emit_burst_now() -> bool {
    return emit_params.burst_step != NONE && emit_global_step() == emit_params.burst_step;
}

/** As partículas da rajada já nascidas antes deste passo, se a base veio antes dela. */
fn emit_burst_before() -> u32 {
    let after = emit_params.burst_step != NONE && emit_global_step() > emit_params.burst_step
        && emit_params.base_step <= emit_params.burst_step;
    return select(0u, emit_params.burst_count, after);
}

/** Partículas a criar neste passo: as da taxa e, no passo dela, a rajada. */
fn emit_spawn_count() -> u32 {
    let burst = select(0u, emit_params.burst_count, emit_burst_now());
    if (emit_saturated()) { return emit_params.capacity; }
    let m = emit_steps();
    return min(emit_total(m + 1u) - emit_total(m) + burst, emit_params.capacity);
}

/** O índice global da primeira partícula deste passo. */
fn emit_emitted() -> u32 {
    let m = emit_steps();
    return emit_params.base_emitted + select(emit_total(m), m * emit_params.capacity, emit_saturated())
        + emit_burst_before();
}

/** A duração do passo (s). */
fn emit_dt() -> f32 {
    return time.stepDt;
}

/** O tempo simulado no fim do passo desta região (s): o mesmo em qualquer taxa de quadros. */
fn emit_time() -> f32 {
    return time_step(emit_params.step) + time.stepDt;
}
