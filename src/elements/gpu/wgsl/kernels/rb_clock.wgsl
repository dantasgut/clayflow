// O carimbo e o tempo de cada região dos parâmetros do LCP, pelo relógio da cena (spec 042: nada na CPU por quadro). A
// região leva o passo do quadro (`step`), a posição dentro dele (`substep`: 0 na predição e no fechamento, k + 1 no
// substep k) e os substeps por passo; o que muda de um quadro para o outro sai de `time`.
// Requer: time, time_step, rb_params.

/**
 * O carimbo do substep: cresce 1 a cada substep, em todos os quadros (a paridade escolhe a região da tabela de warm
 * start que o substep grava; ele lê as entradas do anterior). A região da predição leva o do último substep do passo
 * anterior.
 */
fn rb_contact_stamp() -> u32 {
    return (time.stepCount + rb_params.step) * rb_params.substeps + rb_params.substep;
}

/** O tempo simulado que as funções dos campos recebem (spec 009): o início do passo, ou o fim do substep. */
fn rb_field_time() -> f32 {
    return time_step(rb_params.step) + f32(rb_params.substep) * rb_params.gravity.w;
}
