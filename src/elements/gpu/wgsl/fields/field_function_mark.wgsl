// Os blocos da superfície de nível de um campo de densidade (spec 047, T104): depois da marcação pelas partículas, cada
// invocação olha um bloco da caixa da `DensitySurface` e o insere na tabela do campo (a inserção comum, com o corpo na
// palavra do dono) se a densidade |ψ|² do campo (`density_field_fn`, ponto `density_field`) chega ao nível em algum
// ponto do bloco com a borda — uma amostra a cada 2 voxels, 7 por eixo: a superfície e o interior ficam com bloco, o
// lado de fora longe dela não. O bloco inserido amplia os limites do campo. Um programa por função.
// Requer: NONE, fluid_field, field_common, a inserção `_field`, field_data_atomic, field_counts_write, field_function,
// density_field_point_types, density_field_fn (ponto, com o carregador do registro), time.

/** As amostras por eixo num bloco com a borda (os voxels −2, 0, …, 10). */
const FIELD_FUNCTION_SAMPLES: i32 = 7;

@compute @workgroup_size(BRICK_INSERT_GROUP_field)
fn field_function_mark_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    brick_insert_begin_field(lid);
    workgroupBarrier();
    let t = gid3.x + gid3.y * nwg.x * BRICK_INSERT_GROUP_field;
    let dims = field_function.dims.xyz;
    if (t < dims.x * dims.y * dims.z) {
        let b = field_function.lo.xyz + vec3i(vec3u(t % dims.x, (t / dims.x) % dims.y, t / (dims.x * dims.y)));
        let data = density_field_fn_params(field_function.dims.w);
        let level = field_function.origin.w;
        var found = false;
        for (var k = 0; k < FIELD_FUNCTION_SAMPLES * FIELD_FUNCTION_SAMPLES * FIELD_FUNCTION_SAMPLES; k++) {
            let s = vec3i(k % FIELD_FUNCTION_SAMPLES, (k / FIELD_FUNCTION_SAMPLES) % FIELD_FUNCTION_SAMPLES,
                k / (FIELD_FUNCTION_SAMPLES * FIELD_FUNCTION_SAMPLES));
            let x = field_voxel_center(b, 2 * s - vec3i(FIELD_APRON)) - field_function.origin.xyz;
            let density = density_field_density(density_field_fn(x, time.simulated, data));
            // O valor não finito do campo não conta.
            if (density >= level && density < 3.0e38) { found = true; }
        }
        if (found) {
            brick_insert_once_field(b, u32(field_function.lo.w));
            let lo = b * BRICK_SIDE - vec3i(FIELD_APRON);
            let hi = (b + vec3i(1)) * BRICK_SIDE + vec3i(FIELD_APRON);
            for (var a = 0u; a < 3u; a++) {
                atomicMin(&field_data_atomic[a], brick_ordered(lo[a]));
                atomicMax(&field_data_atomic[a + 3u], brick_ordered(hi[a]));
            }
        }
    }
    brick_allocate_won_field(lid);
}
