// Consulta do céu físico (spec 033, R4): a radiância do céu numa direção de mundo (+y para cima) pela tabela da vista do
// céu × a iluminância do sol, com o piso noturno; a transmitância do sol até um ponto da cena (a cor física do sol no
// chão); e o fundo visível com o disco do sol. Fonte dos raios que escapam da iluminação global e o fundo da cena.
// Requer: sky_atmosphere, sky_lookup, sky, sky_view_lut, sky_sampler.

/**
 * Radiância do céu (sem o disco do sol) vinda da direção `dir` (unitária, mundo): a soma do que cada luz direcional do
 * céu espalha na atmosfera (spec 042: a faixa de cada uma na tabela × a iluminância dela), mais o piso noturno.
 */
fn sky_radiance(dir: vec3f) -> vec3f {
    let r = sky_bottom() + max(sky.radii.w, 0.001);
    let zenith = acos(clamp(dir.y, -1.0, 1.0));
    let a = dir.xz;
    let la = length(a);
    let band = f32(textureDimensions(sky_view_lut).y / SKY_LIGHTS);
    var sum = vec3f(0.0);
    for (var k = 0u; k < SKY_LIGHTS; k++) {
        let lux = sky_light_illuminance(k);
        if (all(lux <= vec3f(0.0))) { continue; }
        let b = sky_light_direction(k).xz;
        let lb = length(b);
        // Azimute relativo à luz (simétrico): o da luz no zênite ou da vista no zênite é indiferente.
        let cos_az = select(1.0, dot(a, b) / (la * lb), la > 1e-6 && lb > 1e-6);
        let azimuth = acos(clamp(cos_az, -1.0, 1.0));
        let uv = sky_view_uv(zenith, azimuth, r);
        // Dentro da faixa da luz: o filtro não mistura a faixa vizinha.
        let v = (f32(k) + clamp(uv.y, 0.5 / band, 1.0 - 0.5 / band)) / f32(SKY_LIGHTS);
        sum += textureSampleLevel(sky_view_lut, sky_sampler, vec2f(uv.x, v), 0.0).rgb * lux;
    }
    return sum + sky.night.rgb;
}

/**
 * Transmitância da atmosfera do topo até o ponto `p` (metros da cena) para a luz que chega de `to_light` (a direção do
 * ponto para a fonte, unitária): a de qualquer luz direcional (spec 042), não só a do sol do céu.
 */
fn sky_transmittance_toward(p: vec3f, to_light: vec3f) -> vec3f {
    return sky_transmittance(sky_radius_at(p), clamp(to_light.y, -1.0, 1.0));
}

/** Transmitância da atmosfera do topo até o ponto `p` (metros da cena) na direção do sol. */
fn sky_sun_transmittance(p: vec3f) -> vec3f {
    return sky_transmittance_toward(p, sky_sun_direction());
}

/** Teto da radiância do disco do sol no fundo: o alvo da cena é meio-float (máx. 65504). */
const SKY_SUN_DISK_MAX: f32 = 60000.0;

/**
 * Fundo visível: o céu e, dentro do raio angular do sol, o disco atenuado pela atmosfera — a radiância física do disco
 * (iluminância / ângulo sólido, ~10⁹ nits com o sol a 100 mil lux) é limitada ao teto do alvo meio-float. O céu em volta
 * não é limitado aqui (spec 041, T075): o fundo com os froxels tira dele a luz do trecho perto sem sombra e soma a com
 * sombra — o clarão do Mie a poucos graus do sol baixo passa do teto, e o céu limitado antes da diferença deixava cada
 * canal errado de um jeito (a faixa ciano/magenta junto ao sol); quem desenha o fundo limita a soma.
 */
fn sky_background(dir: vec3f) -> vec3f {
    var l = sky_radiance(dir);
    let radius = sky_sun_radius();
    if (sky_sun_disk() && dot(dir, sky_sun_direction()) > cos(radius)) {
        let solid = PI * radius * radius;
        l += min(sky_sun_illuminance() * sky_sun_transmittance(vec3f(0.0)) / solid, vec3f(SKY_SUN_DISK_MAX));
    }
    return l;
}
