// Partículas secundárias da água ampla (spec 050, T078): a geração a partir das águas rasas com a quebra marcada
// (`ShallowWater.dispersion`). Onde a frente quebrada dissipa energia (o registro da quebra: a potência por célula, a
// do ressalto — ρ g c (H2 − H1)³ / (4 H2) por metro de crista) nascem partículas em número proporcional à energia
// dissipada no quadro (`water_rate` por joule, com arredondamento aleatório determinístico): a maior parte como BOLHA
// debaixo da superfície, até a profundidade do degrau da frente (o ar que a quebra leva para dentro: a nuvem de bolhas
// desce até ~H), com a velocidade da água; uma fração (`water_spray`) como BORRIFO na crista, lançado para a frente com
// a celeridade da frente e para cima. A vida é maior onde a quebra é mais forte (`life_min` a `life_max`).
// O teto: os nascimentos de um quadro não passam de capacidade × Δt / a maior vida — o anel nunca substitui uma
// partícula viva (a espuma não some de repente); quando a quebra pede mais, os nascimentos são desbastados por igual.
// (1) `diffuse_water_count_main`: o número a gerar por célula; (2) com a soma de prefixos, `diffuse_water_spawn_main`
// grava as partículas no anel; (3) `diffuse_water_head_main` avança a cabeça do anel.
// Requer: structs DiffuseParams, DiffuseParticle, ParticleLife, ParticleRing; diffuse_base; shallow_water_sample;
// shallow_water_surf; PARTICLE_ALIVE; recursos `diffuse_counts`, `diffuse_offsets`, `diffuse`, `diffuse_life`,
// `diffuse_rings`.

// O máximo de partículas que uma célula gera num quadro.
const DIFFUSE_WATER_MAX: u32 = 24u;
// A variação da vida de uma partícula em volta da do lugar (± 25 %).
const DIFFUSE_WATER_SPREAD: f32 = 0.25;

/** Os nascimentos que cabem num quadro sem o anel alcançar uma partícula viva. */
fn diffuse_water_budget() -> u32 {
    let p = diffuse_params;
    return max(1u, u32(f32(p.capacity) * diffuse_frame_dt() / (p.life_max * (1.0 + DIFFUSE_WATER_SPREAD))));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn diffuse_water_count_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= diffuse_params.fluid_count) { return; }
    var count = 0u;
    if (shallow_water.dispersion != 0u) {
        let power = shallow_water_surf[i].mark.w;
        if (power > 0.0) {
            let expected = diffuse_params.water_rate * power * diffuse_frame_dt();
            count = min(u32(floor(expected + diffuse_rand(i, diffuse_frame(), 0u))), DIFFUSE_WATER_MAX);
        }
    }
    diffuse_counts[i] = count;
}

// A superfície da célula `c` (a da célula `fallback` onde `c` está seca).
fn diffuse_water_level(c: vec2i, fallback: f32) -> f32 {
    let s = shallow_water_cell(c);
    return select(fallback, s.x, s.y > shallow_water.dry);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn diffuse_water_spawn_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let p = diffuse_params;
    if (i >= p.fluid_count) { return; }
    let count = diffuse_counts[i];
    if (count == 0u) { return; }
    let total = diffuse_offsets[p.fluid_count - 1u] + diffuse_counts[p.fluid_count - 1u];
    let budget = diffuse_water_budget();
    let thin = f32(budget) / f32(max(total, 1u));
    let c = vec2i(i32(i % shallow_water.width), i32(i / shallow_water.width));
    let here = shallow_water_cell(c);
    let mark = shallow_water_surf[i].mark;
    let level = here.x + mark.z;
    let stream = shallow_water_velocity(c);
    // A frente anda para onde a superfície desce.
    let grad = vec2f(diffuse_water_level(c + vec2i(1, 0), here.x) - diffuse_water_level(c - vec2i(1, 0), here.x),
        diffuse_water_level(c + vec2i(0, 1), here.x) - diffuse_water_level(c - vec2i(0, 1), here.x));
    let steep = length(grad);
    let ahead = select(vec2f(0.0), -grad / steep, steep > 1e-6);
    // A celeridade da frente: a da onda sobre a água com o degrau.
    let celerity = sqrt(shallow_water.gravity * max(here.y + 0.5 * mark.y, 0.02));
    let life = mix(p.life_min, p.life_max, clamp(mark.w / max(p.water_power, 1e-6), 0.0, 1.0));
    let head = diffuse_rings[p.ring].head;
    let center = shallow_water.origin + vec2f(c) * shallow_water.cell;
    for (var k = 0u; k < count; k++) {
        var place = diffuse_offsets[i] + k;
        if (total > budget) {
            // O desbaste por igual: dos `total` pedidos ficam `budget`, em lugares seguidos do anel.
            let kept = u32(floor(f32(place) * thin));
            if (u32(floor(f32(place + 1u) * thin)) == kept) { continue; }
            place = kept;
        }
        let slot = p.first + (head + place) % p.capacity;
        if ((diffuse_life[slot].flags & PARTICLE_ALIVE) != 0u) { atomicAdd(&diffuse_rings[p.ring].replaced, 1u); }
        let r0 = diffuse_rand(i, diffuse_frame(), 1u + 6u * k);
        let r1 = diffuse_rand(i, diffuse_frame(), 2u + 6u * k);
        let r2 = diffuse_rand(i, diffuse_frame(), 3u + 6u * k);
        let r3 = diffuse_rand(i, diffuse_frame(), 4u + 6u * k);
        let r4 = diffuse_rand(i, diffuse_frame(), 5u + 6u * k);
        let r5 = diffuse_rand(i, diffuse_frame(), 6u + 6u * k);
        let xz = center + (vec2f(r0, r1) - 0.5) * shallow_water.cell;
        var d: DiffuseParticle;
        if (r2 < p.water_spray) {
            // O borrifo: da crista (o alto do rolo), para a frente com a celeridade da frente e para cima.
            let side = vec2f(-ahead.y, ahead.x) * (r4 - 0.5) * 0.4;
            let flat = stream + (ahead * (0.7 + 0.6 * r3) + side) * celerity;
            d.pos = vec4f(xz.x, level + p.water_band * (1.0 + r5), xz.y, DIFFUSE_SPRAY);
            d.vel = vec4f(flat.x, celerity * (0.2 + 0.5 * r5), flat.y, 0.0);
        } else {
            // A bolha: debaixo da superfície, até a profundidade do degrau da frente (sem passar do fundo).
            let deep = min(max(mark.y, p.water_band), here.y) * r3;
            d.pos = vec4f(xz.x, level - p.water_band - deep, xz.y, DIFFUSE_BUBBLE);
            d.vel = vec4f(stream.x, 0.0, stream.y, 0.0);
        }
        diffuse[slot] = d;
        diffuse_life[slot] = ParticleLife(0.0, life * (1.0 + DIFFUSE_WATER_SPREAD * (2.0 * r4 - 1.0)), i, PARTICLE_ALIVE);
    }
}

// A cabeça do anel: avança pelo total gerado (até o teto do quadro).
@compute @workgroup_size(1)
fn diffuse_water_head_main() {
    let n = diffuse_params.fluid_count;
    if (n == 0u) { return; }
    let total = min(diffuse_offsets[n - 1u] + diffuse_counts[n - 1u], diffuse_water_budget());
    let ring = diffuse_params.ring;
    diffuse_rings[ring].head = (diffuse_rings[ring].head + total) % diffuse_params.capacity;
    diffuse_rings[ring].emitted += total;
}
