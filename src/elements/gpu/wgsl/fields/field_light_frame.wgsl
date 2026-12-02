// O referencial de uma luz direcional sobre a caixa do campo e o mapa da luz pela água de cada luz (spec 039 refeita).
// Requer: NONE, fields, lights.

/** Mapas da luz no máximo (os lugares de `fluid_field.lightSlots`). */
const FIELD_LIGHT_SLOTS: u32 = 4u;

/** Palavras por texel do mapa da luz: as camadas (entrada e saída de duas) e o Fresnel, os corpos. */
const FIELD_LIGHT_WORDS: u32 = 8u;

/** O referencial de uma luz direcional sobre a caixa do campo: os eixos do plano, a direção, a origem e o tamanho. */
struct FieldLightFrame {
    u: vec3f,
    v: vec3f,
    dir: vec3f,
    /** O canto (u, v) da grade (preso a múltiplos do texel), no plano mais perto da luz. */
    origin: vec3f,
    /** A extensão da grade em u e em v (o texel em potências de 2 do voxel) e o comprimento ao longo da luz (x = 0: sem caixa). */
    size: vec3f,
}

/** O referencial da luz de direção `direction` (o sentido em que a luz anda) sobre a caixa do campo. */
fn field_light_frame(direction: vec3f) -> FieldLightFrame {
    var f: FieldLightFrame;
    f.dir = normalize(direction);
    let up = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(f.dir.y) > 0.9);
    f.u = normalize(cross(up, f.dir));
    f.v = cross(f.dir, f.u);
    f.size = vec3f(0.0);
    let box = field_box();
    if (any(box[0] >= box[1])) { return f; }
    var lo = vec3f(1e30);
    var hi = vec3f(-1e30);
    for (var c = 0u; c < 8u; c++) {
        let corner = vec3f(select(box[0].x, box[1].x, (c & 1u) != 0u), select(box[0].y, box[1].y, (c & 2u) != 0u),
            select(box[0].z, box[1].z, (c & 4u) != 0u));
        let q = vec3f(dot(corner, f.u), dot(corner, f.v), dot(corner, f.dir));
        lo = min(lo, q);
        hi = max(hi, q);
    }
    // Meio voxel de folga: o texel da borda cobre a superfície que encosta na caixa.
    let pad = 0.5 * field_voxel();
    lo -= vec3f(pad);
    hi += vec3f(pad);
    // A grade presa ao mundo (como nos mapas de sombra estáveis): o texel em potências de 2 do voxel e o canto em
    // múltiplos dele no plano da luz. A caixa cresce e encolhe com os respingos; enquadrada a cada quadro, a grade
    // deslizaria e mudaria de tamanho, e a sombra da água piscaria.
    let res = f32(max(fluid_field.lights.y, 1u));
    let extent = max(hi.x - lo.x, hi.y - lo.y);
    var texel = field_voxel() * exp2(ceil(log2(max(extent / (res * field_voxel()), 1e-6))));
    var corner = floor(lo.xy / texel) * texel;
    // O canto preso pode deixar a caixa passar da grade: o texel seguinte a cobre.
    if (any(corner + vec2f(res * texel) < hi.xy)) {
        texel *= 2.0;
        corner = floor(lo.xy / texel) * texel;
    }
    f.origin = f.u * corner.x + f.v * corner.y + f.dir * lo.z;
    f.size = vec3f(vec2f(res * texel), hi.z - lo.z);
    return f;
}

/** A origem do raio do texel em `uv` ∈ [0, 1]² (no plano mais perto da luz). */
fn field_light_origin(f: FieldLightFrame, uv: vec2f) -> vec3f {
    return f.origin + f.u * (uv.x * f.size.x) + f.v * (uv.y * f.size.y);
}

/**
 * O slot no pool da luz do mapa `k` (`NONE` sem ela): as luzes direcionais que o atlas das vistas da luz deu à vista de meio do
 * campo, na ordem de entrada na cena (`fluid_field.lightSlots`; spec 042) — a água não escolhe luz por conta própria.
 */
fn field_light_slot(k: u32) -> u32 {
    if (k >= min(fluid_field.lights.z, FIELD_LIGHT_SLOTS)) { return NONE; }
    let light = fluid_field.lightSlots[k];
    if (light >= arrayLength(&lights) || lights[light].kind != 0u) { return NONE; }
    return light;
}

/** O mapa da luz do slot `light` (`NONE`: a luz não tem mapa — não é direcional ou não é das que o atlas deu). */
fn field_light_map_of(light: u32) -> u32 {
    if (light == NONE) { return NONE; }
    for (var k = 0u; k < FIELD_LIGHT_SLOTS; k++) {
        if (field_light_slot(k) == light) { return k; }
    }
    return NONE;
}
