// Requer: WORKGROUP_SIZE, BLOCK_SIZE, ray_reference, water_coupling; shallow_water_wake, coupling_counters,
// shallow_water_state, shallow_water_ground.

@compute @workgroup_size(WORKGROUP_SIZE)
fn coupling_request_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (i >= coupling_cell_count()) { return; }
    // O volume que os cascos deslocaram na célula no quadro (a escala fina da esteira: 2²⁴ por m³).
    let moved = abs(f32(atomicLoad(&shallow_water_wake[4u * i + 3u]))) / 16777216.0;
    if (moved < coupling.trigger) { return; }
    let c = vec2i(i32(i % shallow_water.width), i32(i / shallow_water.width));
    let at = shallow_water.origin + vec2f(c) * shallow_water.cell;
    let view = ray_reference();
    let eye = vec3f(view.block.xyz) * BLOCK_SIZE + view.origin;
    let ground = shallow_water_ground[i].x + shallow_water_state[i].x;
    if (distance(eye, vec3f(at.x, ground, at.y)) > coupling.reach) {
        // Longe das vistas: a água ampla fica com a onda da esteira, sem partículas.
        return;
    }
    let priority = u32(clamp(moved / coupling.trigger, 1.0, 1023.0));
    atomicMax(&coupling_counters[COUPLING_REQUEST], (priority << 22u) | (i & 0x3fffffu));
}
