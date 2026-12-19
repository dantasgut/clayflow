// Função pronta do ponto `density_field` (spec 047, T100): a densidade uniforme (os caminhantes passeiam ao acaso).
// Uma `DensityFieldFunction` toma o lugar deste módulo com a mesma assinatura:
//   fn density_field_fn(x: vec3f, time: f32, data: DensityFieldFnParams) -> vec2f
// `x` é o ponto a partir do centro da amostragem do sistema (`sample.center`), `time` o tempo simulado em segundos; a
// função devolve a amplitude ψ (real, imaginária) — a densidade amostrada é |ψ|². O carregador
// `density_field_fn_params(slot)` lê o registro tipado da função no pool da forma dela; a pronta não tem.

struct DensityFieldFnParams {
    _unused: u32,
}

fn density_field_fn_params(slot: u32) -> DensityFieldFnParams {
    return DensityFieldFnParams(0u);
}

fn density_field_fn(x: vec3f, time: f32, data: DensityFieldFnParams) -> vec2f {
    return vec2f(1.0, 0.0);
}
