// Os tipos do ponto `density_field` (spec 047, T100): o campo é uma amplitude complexa ψ (a parte real e a imaginária);
// a densidade que as partículas amostram é |ψ|², e a fase dela vai na cor.
// Requer: TAU.

/** A densidade de uma amplitude: |ψ|². */
fn density_field_density(psi: vec2f) -> f32 {
    return dot(psi, psi);
}

/** A cor da fase de uma amplitude: uma volta de matiz por volta de fase (a fase zero em vermelho, π em ciano). */
fn density_field_phase_color(psi: vec2f) -> vec4f {
    let phase = atan2(psi.y, psi.x);
    return vec4f(0.5 + 0.5 * cos(vec3f(phase) - vec3f(0.0, TAU / 3.0, 2.0 * TAU / 3.0)), 1.0);
}
