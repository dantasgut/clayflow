// Requer: WORKGROUP_SIZE, water_coupling, water_coupling_particles; coupling_cells, coupling_counters.

@compute @workgroup_size(WORKGROUP_SIZE)
fn coupling_count_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (k >= coupling.capacity) { return; }
    let i = coupling.first + k;
    if (!coupling_alive(i)) { return; }
    let c = coupling_particle_cell(i);
    if (!coupling_inside(c)) { return; }
    let cell = COUPLING_CELL_WORDS * (u32(c.y) * shallow_water.width + u32(c.x));
    let speed = min(length(coupling_particles[i].vel.xyz), 10.0);
    atomicAdd(&coupling_cells[cell + COUPLING_COUNT], 1);
    atomicAdd(&coupling_cells[cell + COUPLING_STIR], i32(speed * 1000.0));
    atomicMax(&coupling_cells[cell + COUPLING_TOP], i32(clamp(coupling_particles[i].pos.y, -2.0e6, 2.0e6) * 1000.0));
    atomicAdd(&coupling_counters[COUPLING_ALIVE], 1u);
    // A soma das velocidades (mm/s, cada uma até 10 m/s): a média diz se a água de dentro parou.
    atomicAdd(&coupling_counters[COUPLING_SPEED], u32(speed * 1000.0));
}
