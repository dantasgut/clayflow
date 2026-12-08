// Grade hash: conta os itens de cada balde. Item com `w < 0` fica fora da grade (tratado à parte por quem consulta).

@compute @workgroup_size(WORKGROUP_SIZE)
fn sh_count_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= grid.count) { return; }
    // Com blocos (spec 044), dois vec4f por item: a parte local com o raio e o bloco.
    let blocked = grid.blocked != 0u;
    let item = items[select(i, 2u * i, blocked)];
    if (item.w < 0.0) { return; }
    var cell = sh_cell(item.xyz, grid.cell_size);
    if (blocked) { cell = sh_cell_block(item.xyz, bitcast<vec4i>(items[2u * i + 1u]).xyz, grid.cell_size); }
    atomicAdd(&counts[sh_hash(cell, grid.table_mask)], 1u);
}
