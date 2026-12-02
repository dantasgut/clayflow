// A direção de cada ponto da panorâmica na preparação da luz da imagem do mundo (spec 042, T055).
// Requer: constants.

/** A direção (unitária, espaço da imagem) do ponto `uv` da panorâmica: o inverso de `environment_uv` sem o giro. */
fn environment_prefilter_dir(uv: vec2f) -> vec3f {
    let theta = uv.y * PI;
    let phi = (uv.x - 0.5) * 2.0 * PI;
    let s = sin(theta);
    return vec3f(s * sin(phi), cos(theta), -s * cos(phi));
}
