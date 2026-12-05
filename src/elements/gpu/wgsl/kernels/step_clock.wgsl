// O relógio dos passos da física lido nos kernels (spec 042: nada na CPU por quadro). O tempo de cada passo e de cada
// substep sai do relógio da cena (`time`), não de um registro remontado pela CPU a cada quadro: o passo `k` do quadro
// é o passo global `time.firstStep + k` da série de passos, de tempo `time.stepBase + (time.firstStep + k) · stepDt` —
// o mesmo em qualquer taxa de quadros (spec 009). Requer: time.

/** O tempo simulado no início do passo `k` do quadro (s). */
fn time_step(k: u32) -> f32 {
    return time.stepBase + f32(time.firstStep + k) * time.stepDt;
}

/** A duração de um substep com `substeps` por passo (s). */
fn time_substep_dt(substeps: u32) -> f32 {
    return time.stepDt / f32(substeps);
}

/** O tempo simulado no fim da iteração `iteration` do quadro (o substep `iteration % substeps` do passo `iteration / substeps`). */
fn time_substep(iteration: u32, substeps: u32) -> f32 {
    return time_step(iteration / substeps) + f32(iteration % substeps + 1u) * time_substep_dt(substeps);
}
