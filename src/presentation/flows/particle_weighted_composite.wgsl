// A composição da mistura ponderada das partículas transparentes (spec 047, T038) sobre a cor da cena: a cor média
// ponderada (o acúmulo dividido pelo peso somado) com a cobertura 1 − a transmitância que sobrou — misturada pelo
// pipeline (cor · cobertura + cena · (1 − cobertura)). Onde nenhum cartão foi desenhado, o pixel não é tocado.
// Requer: fullscreen (VsOut, vs_fullscreen); pw_accum, pw_reveal.

@fragment
fn particle_weighted_fs(in: VsOut) -> @location(0) vec4f {
    let pixel = vec2i(in.clip_position.xy);
    let accum = textureLoad(pw_accum, pixel, 0);
    let reveal = textureLoad(pw_reveal, pixel, 0).r;
    if (!(accum.a > 0.0)) { discard; }
    // O acúmulo que estourou o meio-float (infinito) fica no teto do formato da cena.
    let color = min(accum.rgb / max(accum.a, 1e-5), vec3f(65504.0));
    return vec4f(color, 1.0 - reveal);
}
