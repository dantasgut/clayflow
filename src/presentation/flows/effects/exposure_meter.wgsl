// Exposição automática (spec 042, T057): a medida e a adaptação, uma invocação por quadro. A medida é a média
// logarítmica da luminância do alvo da cena (a cor HDR linear, antes dos efeitos) numa grade fixa de pontos; a exposição
// alvo leva essa média ao cinza médio (0,18), dentro da faixa da apresentação (`presentation.evMin`, `evMax`); a
// adaptação aproxima a exposição do quadro anterior (a série `exposure`, spec 037) da alvo com a constante de tempo
// `EXPOSURE_TAU` — sem quadro anterior, a alvo. Grava na fatia do quadro: a exposição linear (2^EV), a exposição em EV,
// a marca de escrita e a média medida (log2).
// Requer: WORKGROUP_SIZE, color, presentation, time, exposure_scene, exposure_out, exposure_prev.

/** Pontos da grade da medida por eixo. */
const EXPOSURE_GRID: u32 = 32u;
/** A luminância a que a média da cena é levada (o cinza médio). */
const EXPOSURE_KEY: f32 = 0.18;
/** Piso da luminância na média (o preto não leva a média a −∞). */
const EXPOSURE_FLOOR: f32 = 1e-6;
/** Constante de tempo da adaptação (s). */
const EXPOSURE_TAU: f32 = 0.5;

@compute @workgroup_size(WORKGROUP_SIZE)
fn exposure_meter_main(@builtin(local_invocation_index) lid: u32) {
    if (lid != 0u) { return; }
    let size = textureDimensions(exposure_scene);
    var sum = 0.0;
    var count = 0.0;
    for (var y = 0u; y < EXPOSURE_GRID; y++) {
        for (var x = 0u; x < EXPOSURE_GRID; x++) {
            let p = min((vec2u(x, y) * 2u + 1u) * size / (2u * EXPOSURE_GRID), size - vec2u(1u));
            let l = luminance(textureLoad(exposure_scene, p, 0).rgb);
            // O valor não finito de um pixel não entra na média.
            if (l == l && l < 1e30) {
                sum += log2(max(l, EXPOSURE_FLOOR));
                count += 1.0;
            }
        }
    }
    let mean = sum / max(count, 1.0);
    var ev = clamp(log2(EXPOSURE_KEY) - mean, presentation.evMin, presentation.evMax);
    if (exposure_prev[2] == 1u) {
        ev = mix(bitcast<f32>(exposure_prev[1]), ev, 1.0 - exp(-time.dt / EXPOSURE_TAU));
    }
    exposure_out[0] = bitcast<u32>(exp2(ev));
    exposure_out[1] = bitcast<u32>(ev);
    exposure_out[2] = 1u;
    exposure_out[3] = bitcast<u32>(mean);
}
