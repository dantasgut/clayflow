// Requer: WORKGROUP_SIZE, PARTICLE_ALIVE, PARTICLE_RETIRED, water_coupling, water_coupling_particles,
// water_coupling_region; coupling_cells, coupling_counters, coupling_free, shallow_water_wake.

@compute @workgroup_size(WORKGROUP_SIZE)
fn coupling_retire_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (k >= coupling.capacity) { return; }
    let i = coupling.first + k;
    if (!coupling_alive(i)) { return; }
    // A célula em que a contagem do quadro pôs a partícula (a caixa de antes de andar): a que saiu da região com a
    // caixa andando devolve a água das partículas que a contagem viu nela — estas.
    var c = coupling_particle_cell_before(i);
    if (!coupling_inside(c)) { return; }
    var cell = COUPLING_CELL_WORDS * (u32(c.y) * shallow_water.width + u32(c.x));
    if (coupling_region.state == COUPLING_DISSOLVING || !coupling_in_region(c)) {
        atomicAdd(&coupling_cells[cell + COUPLING_RETURNED], 1);
    } else {
        // As retiradas da troca são da célula de agora (a que nasceu na célula que entrou é dela).
        c = coupling_particle_cell(i);
        cell = COUPLING_CELL_WORDS * (u32(c.y) * shallow_water.width + u32(c.x));
        if (atomicSub(&coupling_cells[cell + COUPLING_QUOTA], 1) < 1) {
            atomicAdd(&coupling_cells[cell + COUPLING_QUOTA], 1);
            return;
        }
    }
    // O momento da partícula que sai vai para a água ampla (spec 050, T075): o impulso dela entra na soma da esteira
    // da célula (`ShallowWater.wake`, N·s em ponto fixo), que o passo das águas rasas põe nas faces — a onda que sai da
    // região segue com a velocidade que tinha, em vez de a água de fora ter de a ganhar de novo pelo desnível.
    let impulse = 1000.0 * coupling_volume() * coupling_particles[i].vel.xz;
    atomicAdd(&shallow_water_wake[cell + 1u], i32(round(clamp(impulse.x, -1.0e7, 1.0e7) * 64.0)));
    atomicAdd(&shallow_water_wake[cell + 2u], i32(round(clamp(impulse.y, -1.0e7, 1.0e7) * 64.0)));
    coupling_life[i].flags = (coupling_life[i].flags & ~PARTICLE_ALIVE) | PARTICLE_RETIRED;
    let parked = vec3f(coupling_particles[i].pos.x, COUPLING_PARKED_Y, coupling_particles[i].pos.z);
    coupling_particles[i].pos = vec4f(parked, 0.0);
    coupling_particles[i].posOld = vec4f(parked, 0.0);
    coupling_particles[i].vel = vec4f(0.0);
    coupling_free[atomicAdd(&coupling_counters[COUPLING_STACK], 1u)] = k;
}
