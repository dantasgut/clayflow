// Os líquidos de um campo (C20): a gota que molha, a película e o pingo de cada corpo de líquido seguem o líquido dele
// (`fluid_field.liquids`; o corpo aponta o dele em `fluid_field.bodies[corpo].z`). A célula da película guarda o líquido
// da água dela nos bits altos da palavra da superfície (a superfície + 1 nos 16 de baixo); quem escreve essa palavra
// usa o máximo atômico — com dois líquidos chegando à mesma célula, fica o de índice maior, sem depender da ordem.
// Cada passe fixa o líquido corrente (`field_liquid_set`) antes de ler os termos dele.
// Requer: fluid_field, FIELD_FILM_LIQUIDS.

var<private> field_liquid_now: u32 = 0u;

/** Fixa o líquido corrente (o índice na tabela). */
fn field_liquid_set(liquid: u32) {
    field_liquid_now = min(liquid, FIELD_FILM_LIQUIDS - 1u);
}

/**
 * A linha da tabela dos corpos do corpo `body` (o índice + 1, como a junção o grava: `field_gather.body`, o `w` dos itens;
 * sem corpo, a primeira).
 */
fn field_body_row(body: u32) -> vec4u {
    return fluid_field.bodies[min(max(body, 1u) - 1u, fluid_field.media.y - 1u)];
}

/** O líquido do corpo de um item do campo (o `w` dele: o corpo + 1; negativo fora). */
fn field_body_liquid(body: f32) -> u32 {
    if (body < 1.0) { return 0u; }
    return field_body_row(u32(body)).z;
}

/**
 * A linha do líquido corrente: (raio lateral e normal da gota pousada em frações do raio esparso — x = 0 sem calota —,
 * tensão superficial sobre a densidade, viscosidade cinemática).
 */
fn field_liquid() -> vec4f {
    return fluid_field.liquids[field_liquid_now];
}

/** O líquido da palavra da superfície de uma célula da película. */
fn field_film_word_liquid(word: u32) -> u32 {
    return word >> 16u;
}

/** A superfície + 1 da palavra (0: ainda não resolvida). */
fn field_film_word_surface(word: u32) -> u32 {
    return word & 0xFFFFu;
}

/** A palavra da superfície com o líquido `liquid` e a superfície + 1 `surface`. */
fn field_film_word_pack(liquid: u32, surface: u32) -> u32 {
    return (liquid << 16u) | (surface & 0xFFFFu);
}
