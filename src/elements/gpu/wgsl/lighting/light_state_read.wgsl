// A leitura do estado das fontes (spec 042, R10; `light_state.wgsl` o grava): a contagem das luzes, a lista das fontes
// visíveis a raios e a mudança das luzes — a de todas ou a de uma, pela folga fina (o que muda a imagem) ou pela larga
// (o que pede resposta de quem acumula devagar), numa janela de quadros de quem pergunta.
// Requer: light_state, LIGHT_STATE_HEADER, LIGHT_STATE_VISIBLE, LIGHT_STATE_WORDS.

/** As luzes do quadro (os slots usados do pool `Light`). */
fn light_state_count() -> u32 {
    return light_state[1];
}

/** As fontes visíveis a raios do quadro. */
fn light_state_visible_count() -> u32 {
    return light_state[3];
}

/** O slot no pool da `k`-ésima fonte visível a raios. */
fn light_state_visible(k: u32) -> u32 {
    return light_state[LIGHT_STATE_HEADER + k];
}

/** O carimbo `stamp` (o quadro + 1 de uma mudança; 0: nenhuma) está nos últimos `frames` quadros? */
fn light_state_recent(stamp: u32, frames: u32) -> bool {
    return stamp != 0u && light_state[0] + 1u - stamp < frames;
}

/** Alguma luz mudou nos últimos `frames` quadros (a folga fina: o que muda a imagem)? */
fn lights_changed(frames: u32) -> bool {
    return light_state_recent(light_state[4], frames);
}

/** Alguma luz mudou nos últimos `frames` quadros pela folga larga (3 %, 1°, 1 cm)? */
fn lights_changed_coarse(frames: u32) -> bool {
    return light_state_recent(light_state[5], frames);
}

/** A luz `i` mudou nos últimos `frames` quadros (a folga fina)? */
fn light_changed(i: u32, frames: u32) -> bool {
    return light_state_recent(light_state[LIGHT_STATE_HEADER + LIGHT_STATE_VISIBLE + i * LIGHT_STATE_WORDS + 28u], frames);
}
