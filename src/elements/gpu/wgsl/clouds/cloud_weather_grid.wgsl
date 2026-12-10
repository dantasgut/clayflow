// O quadrado do tempo das nuvens (spec 041, R19): centrado na câmera, encaixado no texel dele (lado
// `clouds.weatherMap.z` em `clouds.weatherMap.y` texels) no mundo. O centro vem do uniforme do quadro, no referencial das
// nuvens (a câmera no centro): o de agora e o do quadro em que a fatia anterior da série foi escrita, pela câmera de
// antes (o deslocamento exato dela) — a mesma conta inteira nos dois (a série lida no lugar em que foi escrita, sem
// estado fora da 037).
// Requer: clouds.

/** Lado (m) de um texel do quadrado do tempo. */
fn cloud_weather_texel() -> f32 {
    return clouds.weatherMap.z / clouds.weatherMap.y;
}

/** O centro de agora e o do quadro anterior, no referencial das nuvens de agora (`cloud_frame.wgsl`). */
fn cloud_weather_center_now() -> vec2f {
    return clouds.weatherCenter.xy;
}

fn cloud_weather_center_before() -> vec2f {
    return clouds.weatherCenter.zw;
}

/** As coordenadas [0, 1]² do ponto `xz` (m) no quadrado de centro `center`. */
fn cloud_weather_uv(xz: vec2f, center: vec2f) -> vec2f {
    return (xz - center) / clouds.weatherMap.z + 0.5;
}
