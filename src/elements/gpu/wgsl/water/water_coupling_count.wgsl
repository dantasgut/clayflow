// Requer: WORKGROUP_SIZE, water_coupling, water_coupling_particles; coupling_cells, coupling_counters.

@compute @workgroup_size(WORKGROUP_SIZE)
fn coupling_count_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (k >= coupling.capacity) { return; }
    let i = coupling.first + k;
    if (!coupling_alive(i)) { return; }
    let c = coupling_cell_of(coupling_world(i).xz);
    if (!coupling_inside(c)) { return; }
    atomicAdd(&coupling_cells[4u * (u32(c.y) * shallow_water.width + u32(c.x)) + COUPLING_COUNT], 1);
    atomicAdd(&coupling_counters[COUPLING_ALIVE], 1u);
    atomicMax(&coupling_counters[COUPLING_SPEED], u32(min(length(coupling_particles[i].vel.xyz), 1000.0) * 1000.0));
}
