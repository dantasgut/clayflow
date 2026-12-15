// Função pronta do ponto `particle_update` (spec 047, T019): a partícula segue como está. Uma `UpdateFunction` toma o
// lugar deste módulo com a mesma assinatura:
//   fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange
// `p` é a partícula depois da gravidade e dos campos do passo (posição local ao bloco, bloco, velocidade, idade e
// duração em s, atributos do autor); a função devolve a velocidade, os atributos e a morte (`kill` = 1u).
// `particle_keep(p)` é a mudança que deixa tudo como está. O carregador `particle_update_fn_params(slot)` lê o registro
// tipado da função no pool da forma dela (spec 031); a pronta não tem.
// Requer: particle_io (`ParticleView`, `ParticleChange`, `particle_keep`).

struct UpdateFnParams {
    _unused: u32,
}

fn particle_update_fn_params(slot: u32) -> UpdateFnParams {
    return UpdateFnParams(0u);
}

fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    return particle_keep(p);
}
