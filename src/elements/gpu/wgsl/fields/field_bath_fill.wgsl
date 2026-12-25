// Requer: WORKGROUP_SIZE, fluid_field, field_common, field_lookup, field_counts (leitura), field_density (escrita),
// field_state, field_bath, field_bath_level (ponto).

@compute @workgroup_size(WORKGROUP_SIZE)
fn field_bath_fill_main(
    @builtin(workgroup_id) wid: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let brick = wid.x + wid.y * nwg.x;
    if (!field_bath_active() || brick >= min(field_counts[0].count, fluid_field.sizes.y)) { return; }
    let at = brick_at_field(brick);
    let voxel = field_voxel();
    let reach = 4.0 * voxel;
    let iso = field_iso();
    // Os voxels que a água de fora enche (os de fora das paredes abaixo da superfície dela, e os de baixo do chão):
    // com eles no campo, o nível dele fica o de base (`field_clear_main`).
    var covered = 0u;
    // 64 fileiras (8 × 8) de 8 voxels.
    for (var row = lid; row < 64u; row += WORKGROUP_SIZE) {
        let y = i32(row % 8u);
        let z = i32(row / 8u);
        for (var x = 0; x < BRICK_SIDE; x++) {
            let v = vec3i(x, y, z);
            let p = field_voxel_center(at.xyz, v);
            // A distância para dentro das paredes (negativa fora): a água de fora vale inteira fora e some a dois
            // espaçamentos para dentro.
            let inside = min(min(p.x - field_bath_walls.low.x, field_bath_walls.high.x - p.x),
                min(p.z - field_bath_walls.low.z, field_bath_walls.high.z - p.z));
            let weight = clamp(1.0 - inside / reach, 0.0, 1.0);
            let water = field_bath_level(p.xz + field_bath.shift.xz) - vec2f(field_bath.shift.y);
            if (water.x <= water.y) { continue; }
            // Abaixo do chão o campo segue cheio, na região inteira: a água do campo não tem fundo próprio — o raio
            // que desce por ela acha o chão da cena, como na água de fora. (Com o campo acabando no chão, a face de
            // baixo dele era uma interface água–ar rente ao chão: refletia por dentro e a água da região saía clara.)
            // Só uma camada, da espessura da água que há por cima (quatro voxels no mínimo): num paredão o chão
            // por célula das águas rasas fica à frente do relevo de verdade, e o campo cheio até embaixo aparecia como
            // blocos de água na face da queda.
            if (p.y < water.y + 0.5 * voxel && p.y > water.y - max(4.0 * voxel, water.x - water.y)) {
                atomicMax(&field_density[brick_interior_at(brick, v)], u32(FIELD_DENSITY_ONE));
                covered += 1u;
                continue;
            }
            if (weight <= 0.0) { continue; }
            let density = weight * clamp(iso + (water.x - p.y) / reach, 0.0, 1.0);
            atomicMax(&field_density[brick_interior_at(brick, v)], u32(density * FIELD_DENSITY_ONE + 0.5));
            if (inside <= 0.0 && water.x - p.y >= 0.0) { covered += 1u; }
        }
    }
    if (covered > 0u) { atomicAdd(&field_state[3], covered); }
}
