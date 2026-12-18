// Os voxels de um passo do gás (spec 047, T058): a invocação de cada voxel dos blocos do passo e o voxel global dele.
// Requer: WORKGROUP_SIZE, gas, gas_common, gas_table (leitura).

/** O voxel de uma invocação: o bloco, o índice do voxel nele e o índice dele nos vetores por voxel. */
struct GasVoxel {
    live: bool,
    brick: u32,
    voxel: vec3i,
    index: u32,
}

/** Uma invocação por voxel dos blocos da capacidade; só os dos blocos alocados no passo valem. */
fn gas_voxel_of(gid3: vec3u, nwg: vec3u) -> GasVoxel {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let brick = i / BRICK_VOXELS;
    let live = brick < min(gas_table[GAS_COUNT_WORD], gas.size.w);
    return GasVoxel(live, brick, gas_voxel_at(i % BRICK_VOXELS), i);
}

/** O voxel global do voxel `v` do bloco `brick`. */
fn gas_cell_of(brick: u32, v: vec3i) -> vec3i {
    let w = gas.table.z + 4u * brick;
    return vec3i(bitcast<i32>(gas_table[w]), bitcast<i32>(gas_table[w + 1u]), bitcast<i32>(gas_table[w + 2u]))
        * BRICK_SIDE + v;
}
