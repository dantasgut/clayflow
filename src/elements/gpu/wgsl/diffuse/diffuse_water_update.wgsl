// Partículas secundárias da água ampla (spec 050, T078), um passo: a classificação pela posição em relação à
// superfície das águas rasas (com o rolo da frente quebrada) — no lugar da contagem de vizinhos do fluido de
// partículas — e a dinâmica de cada tipo:
//   - BOLHA (abaixo da superfície): levada pela água no plano, sobe com a velocidade terminal (`water_rise`); ao chegar
//     à superfície vira espuma — a espuma aparece atrás da frente, com atraso, como no mar.
//   - ESPUMA (na superfície): fica na superfície e é levada pela velocidade da água; na areia que a água deixou, fica
//     onde está até a vida acabar.
//   - BORRIFO (acima da superfície): balístico, com a gravidade e o arrasto do ar; acaba ao tocar a água ou o chão.
// Todos envelhecem no mesmo ritmo (a vida de 1,4 a 4,8 s é a da partícula inteira: é o que garante o teto do anel).
// Saiu do domínio das águas rasas: morre.
// Requer: structs DiffuseParams, DiffuseParticle, ParticleLife; diffuse_base; shallow_water_sample; shallow_water_surf;
// PARTICLE_ALIVE; recursos `diffuse`, `diffuse_life`.

// A altura (m) sobre o chão da espuma que a água deixou na areia.
const DIFFUSE_WATER_REST: f32 = 0.003;

// A espessura do rolo (m) no ponto do plano, interpolada das quatro células em volta.
fn diffuse_water_roller(xz: vec2f) -> f32 {
    if (shallow_water.dispersion == 0u) { return 0.0; }
    let g = (xz - shallow_water.origin) / shallow_water.cell;
    let base = vec2i(floor(g));
    let f = g - vec2f(base);
    let a = shallow_water_surf[shallow_water_index(base)].mark.z;
    let b = shallow_water_surf[shallow_water_index(base + vec2i(1, 0))].mark.z;
    let c = shallow_water_surf[shallow_water_index(base + vec2i(0, 1))].mark.z;
    let d = shallow_water_surf[shallow_water_index(base + vec2i(1, 1))].mark.z;
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// O chão (m) no ponto do plano, interpolado das quatro células em volta.
fn diffuse_water_bed(xz: vec2f) -> f32 {
    let g = (xz - shallow_water.origin) / shallow_water.cell;
    let base = vec2i(floor(g));
    let f = g - vec2f(base);
    let a = shallow_water_ground[shallow_water_index(base)].x;
    let b = shallow_water_ground[shallow_water_index(base + vec2i(1, 0))].x;
    let c = shallow_water_ground[shallow_water_index(base + vec2i(0, 1))].x;
    let d = shallow_water_ground[shallow_water_index(base + vec2i(1, 1))].x;
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn diffuse_water_update_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let p = diffuse_params;
    if (i >= p.capacity) { return; }
    let slot = p.first + i;
    if ((diffuse_life[slot].flags & PARTICLE_ALIVE) == 0u) { return; }
    var d = diffuse[slot];
    let dt = time.stepDt;
    var x = d.pos.xyz;
    var v = d.vel.xyz;
    var kind = d.pos.w;
    var alive = true;
    let water = shallow_water_at(x.xz);
    let wet = water.y > shallow_water.dry;
    let bed = diffuse_water_bed(x.xz);
    let level = select(bed, water.x + diffuse_water_roller(x.xz), wet);
    if (kind == DIFFUSE_SPRAY) {
        v = (v + p.gravity * dt) / (1.0 + p.air_drag * dt);
        x += v * dt;
        // O borrifo acaba ao tocar a água ou o chão.
        if (x.y <= max(level, bed)) { alive = false; }
    } else if (!wet) {
        // A espuma que a água deixou na areia.
        kind = DIFFUSE_FOAM;
        v = vec3f(0.0);
        x.y = bed + DIFFUSE_WATER_REST;
    } else if (kind == DIFFUSE_BUBBLE && x.y < level - p.water_band) {
        v = vec3f(water.z, p.water_rise, water.w);
        x += v * dt;
        x.y = max(x.y, bed);
    } else {
        kind = DIFFUSE_FOAM;
        v = vec3f(water.z, 0.0, water.w);
        x += v * dt;
        x.y = level;
    }
    let age = diffuse_life[slot].age + dt;
    let outside = x.x < p.bound_min.x || x.z < p.bound_min.z || x.x > p.bound_max.x || x.z > p.bound_max.z;
    if (!alive || outside || age >= diffuse_life[slot].duration) { diffuse_life[slot].flags = 0u; }
    diffuse_life[slot].age = age;
    d.pos = vec4f(x, kind);
    d.vel = vec4f(v, 0.0);
    diffuse[slot] = d;
}
