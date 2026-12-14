// Partículas secundárias (spec 010), um passo: cada partícula viva conta as partículas do fluido em volta (pela grade
// da busca de vizinhos: células, faixas e índices ordenados) e a velocidade média delas; pela vizinhança vira spray
// (poucos vizinhos: balística com arrasto do ar), espuma (na superfície: levada pelo fluido, se desfaz com o tempo) ou
// bolha (dentro: empuxo e arrasto para a velocidade do fluido). O spray e a bolha sentem os campos de força da cena
// (spec 047, T009). A vida no pool paralelo: envelhece (o spray e a bolha mais devagar) e morre na duração; sai da caixa
// do domínio: morre.
// Requer: structs DiffuseParams, DiffuseParticle, ParticleLife; diffuse_common, ns_table_cell; field_point_types;
// field_accel (ponto); position_block; PARTICLE_ALIVE; recurso `diffuse_life`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn diffuse_update_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let p = diffuse_params;
    if (i >= p.capacity) { return; }
    let slot = p.first + i;
    if ((diffuse_life[slot].flags & PARTICLE_ALIVE) == 0u) { return; }
    var d = diffuse[slot];
    let x = d.pos.xyz;
    // Vizinhos do fluido nas 27 células em volta.
    let rel = (x - p.grid_origin) / p.cell_size;
    let c = vec3i(floor(rel));
    let table = vec3u(p.grid_x, p.grid_y, p.grid_z);
    let domain = vec3u(p.domain_x, p.domain_y, p.domain_z);
    var count = 0u;
    var vsum = vec3f(0.0);
    var wsum = 0.0;
    for (var dz = -1; dz <= 1; dz++) {
        for (var dy = -1; dy <= 1; dy++) {
            for (var dx = -1; dx <= 1; dx++) {
                let cell = ns_table_cell(c + vec3i(dx, dy, dz), domain, table);
                if (cell == NONE) { continue; }
                let start = cell_start[cell];
                let n = cell_count[cell];
                for (var k = 0u; k < n; k++) {
                    let j = sorted_particles[start + k];
                    let r = length(x - diffuse_fluid_pos(j));
                    let w = diffuse_weight(r);
                    if (w <= 0.0) { continue; }
                    count++;
                    vsum += diffuse_fluid_vel(j) * w;
                    wsum += w;
                }
            }
        }
    }
    let vf = select(vec3f(0.0), vsum / wsum, wsum > 0.0);
    var v = d.vel.xyz;
    var age = diffuse_life[slot].age;
    var kind = DIFFUSE_FOAM;
    let dt = time.stepDt;
    // Os campos de força da cena no spray e na bolha (a espuma é levada pelo fluido, que já os sente).
    var field = vec3f(0.0);
    if (count < p.spray_max || count > p.bubble_min) {
        field = field_accel(
            WorldPoint(p.anchor.xyz, x), v, time_step(p.step) + dt, FieldBody(1.0, 0.0, 0.0, 0.0),
        );
    }
    if (count < p.spray_max) {
        kind = DIFFUSE_SPRAY;
        v = (v + (p.gravity + field) * dt) / (1.0 + p.air_drag * dt);
        age += dt * p.spray_aging;
    } else if (count > p.bubble_min) {
        kind = DIFFUSE_BUBBLE;
        v += (-p.buoyancy * p.gravity + field) * dt + p.bubble_drag * (vf - v);
        age += dt * p.spray_aging;
    } else {
        // Espuma: levada pelo fluido; some com o tempo.
        v = vf;
        age += dt;
    }
    let nx = x + v * dt;
    // Saiu da caixa do domínio (por baixo ou pelos lados), ou chegou à duração: morre.
    let outside = nx.y < p.bound_min.y || nx.x < p.bound_min.x || nx.z < p.bound_min.z
        || nx.x > p.bound_max.x || nx.z > p.bound_max.z;
    if (outside || age >= diffuse_life[slot].duration) { diffuse_life[slot].flags = 0u; }
    diffuse_life[slot].age = age;
    d.pos = vec4f(nx, kind);
    d.vel = vec4f(v, 0.0);
    diffuse[slot] = d;
}
