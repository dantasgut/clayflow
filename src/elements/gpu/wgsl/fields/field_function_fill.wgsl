// A densidade de um campo de densidade nos voxels dos blocos da superfície de nível dele (spec 047, T104): no lugar da
// soma das partículas, a densidade |ψ|² do campo (`density_field_fn`, ponto `density_field`) no centro de cada voxel,
// na escala em que o nível da `DensitySurface` cai no nível da superfície do campo (ρ / nível × o nível do quadro), em
// ponto fixo como a das partículas. O filtro, a distância, a borda e a malha seguem iguais. Um grupo por bloco; só os
// blocos do corpo da função (a palavra do dono). Um programa por função.
// Requer: WORKGROUP_SIZE, fluid_field, field_common, field_lookup, field_counts (leitura), field_density_write,
// field_function, density_field_point_types, density_field_fn (ponto, com o carregador do registro), time.

/** O teto da densidade gravada, em níveis: longe da superfície o valor não importa. */
const FIELD_FUNCTION_CEILING: f32 = 8.0;

@compute @workgroup_size(WORKGROUP_SIZE)
fn field_function_fill_main(
    @builtin(workgroup_id) wid: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let brick = wid.x + wid.y * nwg.x;
    if (brick >= min(field_counts[0].count, fluid_field.sizes.y)) { return; }
    let at = brick_at_field(brick);
    if (at.w != field_function.lo.w) { return; }
    let data = density_field_fn_params(field_function.dims.w);
    let scale = field_iso() / field_function.origin.w;
    let ceiling = FIELD_FUNCTION_CEILING * field_iso();
    // 64 fileiras (8 × 8) de 8 voxels.
    for (var row = lid; row < 64u; row += WORKGROUP_SIZE) {
        let y = i32(row % 8u);
        let z = i32(row / 8u);
        for (var x = 0; x < BRICK_SIDE; x++) {
            let v = vec3i(x, y, z);
            let p = field_voxel_center(at.xyz, v) - field_function.origin.xyz;
            var density = density_field_density(density_field_fn(p, time.simulated, data)) * scale;
            // O valor não finito do campo fica de fora.
            if (!(density < 3.0e38)) { density = 0.0; }
            atomicStore(&field_density[brick_interior_at(brick, v)],
                u32(clamp(density, 0.0, ceiling) * FIELD_DENSITY_ONE + 0.5));
        }
    }
}
