// Contribuição do campo dos fluidos ao ponto `ray_volume_hit` (spec 033, R11): o cruzamento mais próximo do raio com a
// superfície da água (entrando; com a origem dentro, saindo) pela marcha no campo, com a normal tricúbica, a curvatura
// (`field_curvature_at`: a lente que a superfície é para o cone de quem a atravessa) e o corpo
// (índice + 1 na tabela `bodies`, o material no contribuinte). Nunca marcado em movimento (spec 034): o que a água
// mostra muda por refração, não por um deslocamento que a reprojeção siga — quem acumula o sinal traçado encurta o
// histórico pelo gradiente temporal (a amostra do quadro anterior refeita na cena de agora), na medida da mudança da
// imagem; a marca descartaria o histórico de toda a água a cada passo, e a parada tremeria.
// O lado da origem: o conhecido de quem chama (`side` 0 fora, 1 dentro: a partida de uma superfície que ele acabou de
// cruzar ou em que refletiu — a marcha não reacerta essa superfície), ou, desconhecido (−1), o sinal de φ nela.
// Requer: ray_volume_types, fields.

fn ray_volume_hit(origin_frame: vec3f, dir: vec3f, t_max: f32, side: i32) -> RayVolumeHit {
    // O campo mora no mundo absoluto (spec 044, provisório): o raio chega do referencial do quadro, o acerto volta a ele.
    let off = field_frame_offset();
    let origin = origin_frame + off;
    let none = RayVolumeHit(t_max, origin_frame + dir * t_max, -dir, 0u, false, false, 0u, false, 0.0, 0.0);
    let span = field_clip(origin, dir, 0.0, t_max);
    if (span.x >= span.y) { return none; }
    let start = span.x <= 0.0;
    var inside = start && field_phi_at(origin) < 0.0;
    if (side >= 0) { inside = start && side == 1; }
    // O raio que entra na caixa do campo pelo lado já dentro da água (a água de fora em volta da região das partículas,
    // spec 050, T076: a água continua além dos lados, que não são superfície) está dentro: o cruzamento é a saída dele.
    // Como entrada, o lado virava uma interface ar–água no meio da água: os fótons que vinham pela água de fora
    // desviavam nela (uma faixa escura no fundo de dentro junto às paredes do lado do sol, e uma clara fora).
    if (!start && field_phi_at(origin + dir * (span.x + 1e-4)) < 0.0) { inside = true; }
    let h = field_march(origin, dir, span.x, span.y, inside, true, start && side >= 0);
    if (!h.hit) { return none; }
    // Com a origem dentro, o corpo em que ela está; partindo da superfície, ela pode cair num bloco vazio (o Newton leva o
    // ponto até a tricúbica, além da borda do bloco): então o do acerto de saída.
    var body = h.body;
    if (inside) {
        let at = field_body_at(origin);
        if (at != 0u) { body = at; }
    }
    return RayVolumeHit(h.t, h.p - off, h.n, body, true, inside, 0u, false, fluid_field.grid.x,
        field_curvature_at(h.p, h.n));
}
