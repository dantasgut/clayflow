// Requer: NONE, fluid_field, field_common, a inserção `_field`, field_data_atomic, field_counts (escrita), field_bath,
// field_bath_level (ponto).

@compute @workgroup_size(BRICK_INSERT_GROUP_field)
fn field_bath_mark_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    brick_insert_begin_field(lid);
    workgroupBarrier();
    let t = gid3.x + gid3.y * nwg.x * BRICK_INSERT_GROUP_field;
    let dims = field_bath.dims.xyz;
    if (field_bath_active() && t < dims.x * dims.y * dims.z) {
        let box = field_bath_box();
        let size = field_brick_size();
        let base = vec3i(floor(vec3f(box.x, field_bath_walls.low.y, box.y) / size)) - vec3i(0, 1, 0);
        let b = base + vec3i(vec3u(t % dims.x, (t / dims.x) % dims.y, t / (dims.x * dims.y)));
        let lo = vec3f(b) * size;
        let hi = lo + size;
        // O bloco toca a região com a faixa, e não fica todo dentro das paredes (ali as partículas marcam).
        let touches = lo.x < box.z && hi.x > box.x && lo.z < box.w && hi.z > box.y;
        let reach = 4.0 * field_voxel();
        let inner = lo.x > field_bath_walls.low.x + reach && hi.x < field_bath_walls.high.x - reach
            && lo.z > field_bath_walls.low.z + reach && hi.z < field_bath_walls.high.z - reach;
        if (touches) {
            let water = field_bath_level(0.5 * (lo.xz + hi.xz) + field_bath.shift.xz) - vec2f(field_bath.shift.y);
            // Na faixa, do chão à superfície; em toda a região, a camada do chão e a de baixo dele (ver o
            // preenchimento: a água do campo não acaba no chão).
            let ring = !inner && hi.y > water.y - reach && lo.y < water.x + reach;
            let bed = hi.y > water.y - size && lo.y < water.y + reach;
            if (water.x > water.y && (ring || bed)) {
                brick_insert_once_field(b, field_bath.dims.w);
                atomicMin(&field_data_atomic[1u], brick_ordered(b.y * BRICK_SIDE - FIELD_APRON));
                atomicMax(&field_data_atomic[4u], brick_ordered((b.y + 1) * BRICK_SIDE + FIELD_APRON));
            }
        }
    }
    brick_allocate_won_field(lid);
}

// Os limites do campo no plano: os da região com a faixa, em voxels (uma invocação, depois da marcação).
@compute @workgroup_size(1)
fn field_bath_bounds_main() {
    if (!field_bath_active()) { return; }
    let box = field_bath_box() / field_voxel();
    atomicStore(&field_data_atomic[0u], brick_ordered(i32(round(box.x))));
    atomicStore(&field_data_atomic[2u], brick_ordered(i32(round(box.y))));
    atomicStore(&field_data_atomic[3u], brick_ordered(i32(round(box.z))));
    atomicStore(&field_data_atomic[5u], brick_ordered(i32(round(box.w))));
}
