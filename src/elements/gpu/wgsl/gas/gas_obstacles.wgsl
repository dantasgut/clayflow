// Os obstáculos do gás (spec 047, T059): pela distância aos colisores da cena (`collider_set`, a colisão única da
// spec 046). `gas_solid_main` marca cada célula do passo — sólida (o centro dentro de um colisor), fora da caixa do
// volume (ar livre: pressão zero) ou livre; `gas_faces_main` põe em cada face que toca uma célula sólida a velocidade
// do colisor ali (zero no parado; a do corpo no que se move — o gás é empurrado por ele). A projeção não mexe nessas
// faces: o gás não atravessa o sólido.
// Requer: WORKGROUP_SIZE, NONE, gas, gas_common, gas_grid, collider_set, step_clock, gas_state, gas_work.

/** O centro (em voxels) → o ponto no referencial dos colisores (a âncora do domínio das partículas, spec 044). */
fn gas_collider_point(g: vec3f) -> vec3f {
    return relative_point(gas.block.xyz, gas.origin.xyz + g * gas_voxel(), collider_counts.anchor.xyz, vec3f(0.0));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_solid_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    collider_time = time_step(time.steps);
    collider_back = 0.0;
    let cell = gas_cell_of(at.brick, at.voxel);
    var mark = GAS_CELL_OPEN;
    if (gas_inside(cell)) {
        let p = gas_collider_point(vec3f(cell) + vec3f(0.5));
        mark = select(GAS_CELL_FLUID, GAS_CELL_SOLID, collider_set_distance_within(p, gas_voxel()) < 0.0);
    }
    gas_work[at.index * 4u + 3u] = mark;
}

/** A célula de índice `i` é sólida? */
fn gas_is_solid(i: u32) -> bool {
    if (i == NONE) { return false; }
    return gas_work[i * 4u + 3u] == GAS_CELL_SOLID;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_faces_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = gas_voxel_of(gid3, nwg);
    if (!at.live) { return; }
    collider_time = time_step(time.steps);
    collider_back = 0.0;
    let solid = gas_is_solid(at.index);
    let cell = gas_cell_of(at.brick, at.voxel);
    for (var c = 0u; c < 3u; c++) {
        var e = vec3i(0);
        e[c] = 1;
        if (!solid && !gas_is_solid(gas_near(at.brick, at.voxel - e))) { continue; }
        var face = vec3f(cell) + vec3f(0.5);
        face[c] -= 0.5;
        let p = gas_collider_point(face);
        // O colisor mais perto da face: a velocidade da superfície dele ali.
        var nearest = 3.0e38;
        var velocity = vec3f(0.0);
        var near = collision_near_begin(p, 2.0 * gas_voxel());
        while (collision_near_next(&near)) {
            let hit = collider_set_contact(near.shape, p);
            let d = hit.hit.dist - hit.margin;
            if (d < nearest) {
                nearest = d;
                velocity = collider_owner_velocity(hit.owner, p);
            }
        }
        gas_state[at.index * GAS_WORDS + c] = velocity[c];
    }
}
