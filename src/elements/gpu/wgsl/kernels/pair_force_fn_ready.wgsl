// As interações do autor entre pares (ponto `pair_force`, spec 047, T077):
//   fn pair_force_fn(a: PairSide, b: PairSide, r: vec3f, data: PairForceFnParams) -> PairResult
// `r` vai de `b` até `a` (pela imagem mais próxima nos limites periódicos); a função vale para o par de espécies da
// `PairInteraction` que a traz, dentro do corte dela. Pronto: nenhuma função (resultado nulo). Com funções na cena, a
// C2 troca este módulo pela composição: `pair_force_custom` chama a função cuja chave é a do par.
// Requer: pair_force_point_types.

fn pair_force_custom(key: u32, a: PairSide, b: PairSide, r: vec3f) -> PairResult {
    return PairResult(vec3f(0.0), 0.0, 0.0);
}
