// Requer: WORKGROUP_SIZE, PARTICLE_ALIVE, PARTICLE_RETIRED, water_coupling, water_coupling_particles,
// water_coupling_region; coupling_cells, coupling_counters, coupling_free.

@compute @workgroup_size(WORKGROUP_SIZE)
fn coupling_retire_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (k >= coupling.capacity) { return; }
    let i = coupling.first + k;
    if (!coupling_alive(i)) { return; }
    let world = coupling_world(i);
    let c = coupling_cell_of(world.xz);
    if (!coupling_inside(c)) { return; }
    let cell = 4u * (u32(c.y) * shallow_water.width + u32(c.x));
    if (coupling_region.state == COUPLING_DISSOLVING || !coupling_in_region(c)) {
        atomicAdd(&coupling_cells[cell + COUPLING_RETURNED], 1);
    } else {
        if (atomicSub(&coupling_cells[cell + COUPLING_QUOTA], 1) < 1) {
            atomicAdd(&coupling_cells[cell + COUPLING_QUOTA], 1);
            return;
        }
    }
    coupling_life[i].flags = (coupling_life[i].flags & ~PARTICLE_ALIVE) | PARTICLE_RETIRED;
    let parked = vec3f(coupling_particles[i].pos.x, COUPLING_PARKED_Y, coupling_particles[i].pos.z);
    coupling_particles[i].pos = vec4f(parked, 0.0);
    coupling_particles[i].posOld = vec4f(parked, 0.0);
    coupling_particles[i].vel = vec4f(0.0);
    coupling_free[atomicAdd(&coupling_counters[COUPLING_STACK], 1u)] = k;
}
