// A leitura das águas rasas num ponto do plano (spec 050): o estado do `ShallowWater` da cena (a profundidade e a
// velocidade por célula) e o chão dele.
// Requer: shallow_water (os parâmetros), shallow_water_state, shallow_water_ground.

fn shallow_water_index(c: vec2i) -> u32 {
    let q = clamp(c, vec2i(0), vec2i(i32(shallow_water.width) - 1, i32(shallow_water.height) - 1));
    return u32(q.y) * shallow_water.width + u32(q.x);
}

// A altura da superfície na célula `c` (o chão mais a profundidade) e a profundidade.
fn shallow_water_cell(c: vec2i) -> vec2f {
    let i = shallow_water_index(c);
    let h = shallow_water_state[i].x;
    return vec2f(shallow_water_ground[i].x + h, h);
}

// A velocidade (x, z) no centro da célula `c`: a média das faces dela.
fn shallow_water_velocity(c: vec2i) -> vec2f {
    let n = vec2i(i32(shallow_water.width), i32(shallow_water.height));
    let here = shallow_water_state[shallow_water_index(c)];
    var east = 0.0;
    if (c.x + 1 < n.x) { east = shallow_water_state[shallow_water_index(c + vec2i(1, 0))].y; }
    var north = 0.0;
    if (c.y + 1 < n.y) { north = shallow_water_state[shallow_water_index(c + vec2i(0, 1))].z; }
    return 0.5 * vec2f(here.y + east, here.z + north);
}

// A água no ponto `xz`: (a altura da superfície, a profundidade, a velocidade em x e em z), interpolada das quatro
// células em volta. A célula seca não entra na média da superfície — a água acaba na margem sem subir nem descer
// para o chão seco; onde as quatro são secas a superfície fica 5 cm debaixo do chão.
fn shallow_water_at(xz: vec2f) -> vec4f {
    let g = (xz - shallow_water.origin) / shallow_water.cell;
    let base = vec2i(floor(g));
    let f = g - vec2f(base);
    var surface = 0.0;
    var wet = 0.0;
    var depth = 0.0;
    var ground = 0.0;
    var velocity = vec2f(0.0);
    for (var j = 0; j < 2; j++) {
        for (var i = 0; i < 2; i++) {
            let c = base + vec2i(i, j);
            let weight = select(1.0 - f.x, f.x, i == 1) * select(1.0 - f.y, f.y, j == 1);
            let s = shallow_water_cell(c);
            ground += weight * (s.x - s.y);
            depth += weight * s.y;
            if (s.y > shallow_water.dry) {
                surface += weight * s.x;
                wet += weight;
                velocity += weight * shallow_water_velocity(c);
            }
        }
    }
    if (wet <= 1e-6) { return vec4f(ground - 0.05, 0.0, 0.0, 0.0); }
    return vec4f(surface / wet, depth, velocity / wet);
}
