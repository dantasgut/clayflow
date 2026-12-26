// Partículas secundárias (spec 010), depois do passo: colisão com os colliders da cena (o spray que toca um sólido se
// desfaz nele; espuma e bolha saem de dentro) e o vértice de cada uma na nuvem de pontos do desenho — posição, tipo e
// fração de vida no uv; a morta vai para longe (cortada).
// Requer: structs DiffuseParams, DiffuseParticle, ParticleLife; collider_set; PARTICLE_ALIVE; recursos `diffuse_params`,
// `diffuse`, `diffuse_life`, `diffuse_vertices`.

const DIFFUSE_FAR: f32 = 1.0e9;

@compute @workgroup_size(WORKGROUP_SIZE)
fn diffuse_collide_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    collider_time = time_step(diffuse_params.step) + time.stepDt;
    // O corpo dono do colisor na pose do fim deste passo (C18), como os solvers o veem: não a do fim do quadro.
    collider_back = time_step(time.steps) - collider_time;
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= diffuse_params.capacity) { return; }
    let slot = diffuse_params.first + i;
    var d = diffuse[slot];
    var alive = (diffuse_life[slot].flags & PARTICLE_ALIVE) != 0u;
    if (alive) {
        var x = d.pos.xyz;
        var v = d.vel.xyz;
        let before = x;
        let coming = v;
        // Colisão contínua desde o começo do passo (a atualização andou `v · dt`; a varredura comum, spec 046).
        x = collision_sweep(x - v * time.stepDt, x, 0.0);
        contact_push_out(&x, &v, 0.0, 0.0);
        if ((any(x != before) || any(v != coming)) && d.pos.w == 0.0) {
            // Spray que bateu num sólido (o contato o deslocou ou o freou): absorvido — não quica nem fica parado.
            diffuse_life[slot].flags = 0u;
            alive = false;
        } else {
            d.pos = vec4f(x, d.pos.w);
            d.vel = vec4f(v, d.vel.w);
            diffuse[slot] = d;
        }
    }
    let o = i * 8u;
    let pos = select(vec3f(0.0, DIFFUSE_FAR, 0.0), d.pos.xyz, alive);
    diffuse_vertices[o] = pos.x;
    diffuse_vertices[o + 1u] = pos.y;
    diffuse_vertices[o + 2u] = pos.z;
    diffuse_vertices[o + 3u] = 0.0;
    diffuse_vertices[o + 4u] = 1.0;
    diffuse_vertices[o + 5u] = 0.0;
    diffuse_vertices[o + 6u] = d.pos.w;
    let remaining = diffuse_life[slot].duration - diffuse_life[slot].age;
    diffuse_vertices[o + 7u] = clamp(remaining / max(diffuse_params.lifetime, 1e-6), 0.0, 1.0);
}
