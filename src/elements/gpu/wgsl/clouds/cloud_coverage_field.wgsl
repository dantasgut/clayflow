// A cobertura local padrão (spec 041, R4): sem função de cobertura, a cobertura pedida é a fração do céu coberta. Um fBm
// de gradiente 2D (3 oitavas, células de 8 km) levado a distribuição uniforme `u` pela função normal acumulada
// aproximada (`1/(1 + e^(−1,702·x/σ))`, σ = 0,2014 medido na referência u32) varia a cobertura local em grande escala:
// `L = g(c, tipo) + 0,4·(u − 0,5)`, e `g` é a inversa da área coberta medida na referência f64 com os volumes completos
// (a fração das colunas com transmitância < 0,5; tabelas do cúmulo e do estrato, `cloud_coverage_calibration` em
// research.md, R4). Com `c = 0`, nada; com `c = 1`, `L ≥ 1` em todo ponto (sem buracos). Espelho de `coverageField` em
// `cloudModel.ts`. O tipo local (`cloud_type_field`) varia em volta do tipo pedido.
// Os campos moram no referencial do vento; o ponto chega no referencial das nuvens (a câmera no centro, spec 044) e a
// célula da rede sai exata a qualquer distância da origem (T048b): a célula da câmera na oitava mais fina
// (`clouds.fieldCell`, inteira) e o resto dela (`clouds.fieldRest`), as oitavas mais grossas por deslocamento de bits.
// Requer: node_noise, clouds, CLOUD_COVERAGE_FIELD_CELL, CLOUD_TYPE_FIELD_CELL.

const CLOUD_COVERAGE_SIGMA: f32 = 0.2014;
const CLOUD_COVERAGE_SPREAD: f32 = 0.4;
const CLOUD_TYPE_SPREAD: f32 = 0.8;

/**
 * O ruído de gradiente da oitava com células de `fine · 2^shift` m no ponto `x` (m, referencial das nuvens), a câmera na
 * célula `cell` da oitava mais fina (lado `fine`) com o resto `rest`: a célula da rede inteira, a fração pequena.
 */
fn cloud_field_noise(x: vec2f, cell: vec2i, rest: vec2f, fine: f32, shift: u32, seed: u32) -> f32 {
    let size = fine * f32(1u << shift);
    let q = (vec2f(cell & vec2i((1i << shift) - 1i)) * fine + rest + x) / size;
    let c = (cell >> vec2u(shift)) + vec2i(floor(q));
    return gradient_noise2_cell(bitcast<vec2u>(c) + node_noise_seed2(seed), fract(q));
}

/** Área coberta medida em g = 0, 0,1, …, 0,7 (cúmulo e estrato). */
const CLOUD_AREA_CUMULUS = array<f32, 8>(0.0, 0.016, 0.142, 0.370, 0.604, 0.834, 0.975, 0.999);
const CLOUD_AREA_STRATUS = array<f32, 8>(0.0, 0.004, 0.063, 0.242, 0.476, 0.720, 0.914, 0.989);

/** A inversa da área coberta numa tabela: g para a fração `c`. */
fn cloud_coverage_inverse(c: f32, stratus: bool) -> f32 {
    if (c <= 0.0) { return -1.0; }
    if (c >= 1.0) { return 1.2; }
    var g = 0.7 + (c - 0.999) / 0.001 * 0.5;
    for (var k = 1u; k < 8u; k++) {
        let a0 = select(CLOUD_AREA_CUMULUS[k - 1u], CLOUD_AREA_STRATUS[k - 1u], stratus);
        let a1 = select(CLOUD_AREA_CUMULUS[k], CLOUD_AREA_STRATUS[k], stratus);
        if (c <= a1) {
            g = (f32(k) - 1.0 + (c - a0) / max(a1 - a0, 1e-6)) * 0.1;
            break;
        }
    }
    return g;
}

/** A cobertura local em `xz` (m, referencial das nuvens) para a cobertura pedida `c` e o tipo `t`. */
fn cloud_coverage_field(xz: vec2f, c: f32, t: f32) -> f32 {
    var s = 0.0;
    var a = 1.0;
    var n = 0.0;
    for (var k = 0u; k < 3u; k++) {
        s += a * cloud_field_noise(xz, clouds.fieldCell.xy, clouds.fieldRest.xy, CLOUD_COVERAGE_FIELD_CELL, 2u - k, k);
        n += a;
        a *= 0.5;
    }
    let u = 1.0 / (1.0 + exp(-1.702 * (s / n) / CLOUD_COVERAGE_SIGMA));
    let k = clamp(t * 2.0, 0.0, 1.0);
    let g = mix(cloud_coverage_inverse(c, true), cloud_coverage_inverse(c, false), k);
    return clamp(g + CLOUD_COVERAGE_SPREAD * (u - 0.5), 0.0, 1.0);
}

/**
 * O tipo local em `xz` (m, referencial das nuvens) para o tipo pedido `t`: `t + 0,8·(u₂ − 0,5)`, `u₂` o campo uniforme de 2
 * oitavas de gradiente com células de 3 km e sementes próprias — uma nuvem sobe mais que a outra (com o tipo igual em
 * todo ponto, o topo de todas ficava na curva de nível do perfil: 10–90 % dos topos em 413 m; com o campo, 1,1 km).
 * Espelho de `typeField` em `cloudModel.ts`.
 */
fn cloud_type_field(xz: vec2f, t: f32) -> f32 {
    var s = 0.0;
    var a = 1.0;
    var n = 0.0;
    for (var k = 0u; k < 2u; k++) {
        s += a * cloud_field_noise(xz, clouds.fieldCell.zw, clouds.fieldRest.zw, CLOUD_TYPE_FIELD_CELL, 1u - k, k + 3u);
        n += a;
        a *= 0.5;
    }
    let u = 1.0 / (1.0 + exp(-1.702 * (s / n) / CLOUD_COVERAGE_SIGMA));
    return clamp(t + CLOUD_TYPE_SPREAD * (u - 0.5), 0.0, 1.0);
}
