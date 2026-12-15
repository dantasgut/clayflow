// Partículas secundárias (spec 010), um passo: cada partícula viva conta as partículas do fluido em volta (pela grade
// da busca de vizinhos: células, faixas e índices ordenados) e a velocidade média delas; pela vizinhança vira spray
// (poucos vizinhos: balística com arrasto do ar), espuma (na superfície: levada pelo fluido, se desfaz com o tempo) ou
// bolha (dentro: empuxo e arrasto para a velocidade do fluido). O spray e a bolha sentem os campos de força da cena
// (spec 047, T009). A vida no pool paralelo: envelhece (o spray e a bolha mais devagar) e morre na duração; sai da caixa
// do domínio: morre.
// A evolução de cada tipo é uma função no formato do ponto `particle_update` (spec 047, T030: a vista da partícula e a
// vizinhança do fluido; devolve a mudança); depois dela, a função do autor (`UpdateFunction` nas secundárias).
// Requer: structs DiffuseParams, DiffuseParticle, ParticleLife; diffuse_common, ns_table_cell; field_point_types;
// field_accel (ponto); particle_update_fn (ponto); particle_io (sem atributos); position_block; PARTICLE_ALIVE; recurso
// `diffuse_life`.

/** A vizinhança do fluido de uma secundária no passo: quantas partículas dele em volta, a velocidade média e o passo. */
struct DiffuseNeighborhood {
    count: u32,
    velocity: vec3f,
    dt: f32,
}

/** Os campos de força da cena na secundária (o spray e a bolha os sentem; a espuma é levada pelo fluido). */
fn diffuse_field(p: ParticleView, dt: f32) -> vec3f {
    return field_accel(
        WorldPoint(p.block, p.position), p.velocity, time_step(diffuse_params.step) + dt, FieldBody(1.0, 0.0, 0.0, 0.0),
    );
}

/** O borrifo (spec 047, T030): balística com a gravidade, os campos e o arrasto do ar. */
fn diffuse_spray_update(p: ParticleView, env: DiffuseNeighborhood) -> ParticleChange {
    var c = particle_keep(p);
    let dt = env.dt;
    c.velocity = (p.velocity + (diffuse_params.gravity + diffuse_field(p, dt)) * dt) / (1.0 + diffuse_params.air_drag * dt);
    return c;
}

/** A bolha: o empuxo, os campos e o arrasto para a velocidade do fluido. */
fn diffuse_bubble_update(p: ParticleView, env: DiffuseNeighborhood) -> ParticleChange {
    var c = particle_keep(p);
    let dt = env.dt;
    c.velocity = p.velocity + (-diffuse_params.buoyancy * diffuse_params.gravity + diffuse_field(p, dt)) * dt
        + diffuse_params.bubble_drag * (env.velocity - p.velocity);
    return c;
}

/** A espuma: levada pelo fluido; some com o tempo. */
fn diffuse_foam_update(p: ParticleView, env: DiffuseNeighborhood) -> ParticleChange {
    var c = particle_keep(p);
    c.velocity = env.velocity;
    return c;
}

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
    let dt = time.stepDt;
    let age0 = diffuse_life[slot].age;
    let view = ParticleView(slot, x, p.anchor.xyz, d.vel.xyz, age0, diffuse_life[slot].duration, ParticleAttributes(0u));
    let env = DiffuseNeighborhood(count, vf, dt);
    // A evolução pelo tipo (spec 047, T030): as funções prontas de cada tipo, e o envelhecimento dele.
    var kind = DIFFUSE_FOAM;
    var change: ParticleChange;
    var aging = 1.0;
    if (count < p.spray_max) {
        kind = DIFFUSE_SPRAY;
        change = diffuse_spray_update(view, env);
        aging = p.spray_aging;
    } else if (count > p.bubble_min) {
        kind = DIFFUSE_BUBBLE;
        change = diffuse_bubble_update(view, env);
        aging = p.spray_aging;
    } else {
        change = diffuse_foam_update(view, env);
    }
    // A função do autor (`UpdateFunction` nas secundárias; a pronta deixa como está), depois da do tipo.
    var after = view;
    after.velocity = change.velocity;
    change = particle_update_fn(after, particle_update_fn_params(p.record_slot));
    var v = change.velocity;
    let age = age0 + dt * aging;
    let nx = x + v * dt;
    // Saiu da caixa do domínio (por baixo ou pelos lados), ou chegou à duração: morre.
    let outside = nx.y < p.bound_min.y || nx.x < p.bound_min.x || nx.z < p.bound_min.z
        || nx.x > p.bound_max.x || nx.z > p.bound_max.z;
    if (outside || age >= diffuse_life[slot].duration || change.kill != 0u) { diffuse_life[slot].flags = 0u; }
    diffuse_life[slot].age = age;
    d.pos = vec4f(nx, kind);
    d.vel = vec4f(v, 0.0);
    diffuse[slot] = d;
}
