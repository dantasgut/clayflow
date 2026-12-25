// Corpos rígidos na água ampla (spec 050, US7): o empuxo e o arrasto de cada forma de collider com corpo dono que se
// move, somados na reação do corpo (`RigidReaction`, P7) — o `RigidReactionFlow` os aplica à velocidade no fim da
// física do quadro. Cada forma é amostrada numa grade de `WATER_BODY_SIDE`³ pontos no referencial dela; o ponto dentro da
// forma e abaixo da superfície da água leva a parcela dele do volume: o empuxo é o peso da água que ela desloca
// (Arquimedes) e o arrasto, o da pressão dinâmica da água contra a velocidade do ponto (½ ρ Cd A |v| v, com A a face
// da parcela). A parcela cortada pela superfície entra pela fração dela que está abaixo: o corpo que boia assenta sem
// degraus. A água num ponto vem de `water_body_surface` (o mar, as águas rasas).
// Requer: WORKGROUP_SIZE, NONE, contact_reaction (collider_set), position_block, time, water_body (os parâmetros),
// water_body_surface.

// Pontos por lado da grade de amostras de uma forma.
const WATER_BODY_SIDE: u32 = 5u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn water_body_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (k >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    let kind = collision_shape_word(k, COLLISION_WORD_TYPE);
    if (kind == COLLISION_SHAPE_PLANE || kind == COLLISION_SHAPE_SURFACE) { return; }
    let owner = collision_shape_owner(k);
    if (!collider_owner_moves(owner) || collider_bodies[owner].pos.w <= 0.0) { return; }
    let dt = f32(time.steps) * time.stepDt;
    if (dt <= 0.0) { return; }
    // A caixa da forma no referencial dela (as meias medidas por tipo; o casco, a esfera que o contém): a grade de
    // amostras preenche a forma — a caixa da tabela é a da esfera envolvente, e amostrá-la contaria volume a mais ou a
    // menos conforme as proporções da forma.
    let anchor = collider_counts.anchor.xyz;
    let dims = collision_shape_vec4(k, COLLISION_WORD_DIMS);
    var half = vec3f(dims.x);
    if (kind == COLLISION_SHAPE_BOX) {
        half = dims.xyz + vec3f(dims.w);
    } else if (kind == COLLISION_SHAPE_CAPSULE) {
        half = vec3f(dims.y, dims.x + dims.y, dims.y);
    } else if (kind == COLLISION_SHAPE_CYLINDER || kind == COLLISION_SHAPE_CONE) {
        half = vec3f(dims.y + dims.w, dims.x + dims.w, dims.y + dims.w);
    } else if (kind == COLLISION_SHAPE_CONVEX) {
        half = 0.5 * (collision_shape_vec(k, COLLISION_WORD_MAX) - collision_shape_vec(k, COLLISION_WORD_MIN));
    }
    let pose = collider_shape_pose(k);
    var rot = pose.rot;
    let own = collision_shape_vec4(k, COLLISION_WORD_ROTATION);
    if (any(own.xyz != vec3f(0.0))) { rot = quat_mul(rot, own); }
    let cell = 2.0 * half / f32(WATER_BODY_SIDE);
    let volume = cell.x * cell.y * cell.z;
    if (volume <= 0.0) { return; }
    // A face da parcela (para o arrasto) e a altura dela na vertical (para a fração abaixo da superfície).
    let face = pow(volume, 2.0 / 3.0);
    let up = -normalize(water_body.gravity.xyz);
    let g = length(water_body.gravity.xyz);
    let tall = abs(dot(up, quat_rotate_vec(rot, vec3f(cell.x, 0.0, 0.0))))
        + abs(dot(up, quat_rotate_vec(rot, vec3f(0.0, cell.y, 0.0))))
        + abs(dot(up, quat_rotate_vec(rot, vec3f(0.0, 0.0, cell.z))));
    // A parcela não tira do corpo mais movimento do que ele tem ali: a massa do corpo repartida pelas parcelas.
    let share = 1.0 / (collider_bodies[owner].pos.w * f32(WATER_BODY_SIDE * WATER_BODY_SIDE * WATER_BODY_SIDE));
    for (var n = 0u; n < WATER_BODY_SIDE * WATER_BODY_SIDE * WATER_BODY_SIDE; n++) {
        let at = vec3u(n % WATER_BODY_SIDE, (n / WATER_BODY_SIDE) % WATER_BODY_SIDE, n / (WATER_BODY_SIDE * WATER_BODY_SIDE));
        let local = -half + (vec3f(at) + vec3f(0.5)) * cell;
        var inside = true;
        if (kind == COLLISION_SHAPE_CONVEX) {
            inside = collision_hull_distance(collision_shape_word(k, COLLISION_WORD_EXTRA), dims.w, local).dist < 0.0;
        } else if (kind != COLLISION_SHAPE_BOX) {
            inside = shape_distance(kind, dims, local).dist < 0.0;
        }
        if (!inside) { continue; }
        let p = pose.pos + quat_rotate_vec(rot, local);
        // A água no ponto (no mundo): a altura da superfície e a velocidade dela.
        let world = block_absolute(anchor, p);
        let water = water_body_surface(world);
        if (water.w <= 0.0) { continue; }
        let below = clamp((water.x - dot(world, up)) / max(tall, 1e-6) + 0.5, 0.0, 1.0);
        if (below <= 0.0) { continue; }
        let wet = volume * below;
        let buoyancy = water_body.density * g * wet * up;
        let slip = collider_owner_velocity(owner, p) - vec3f(water.y, 0.0, water.z);
        var drag = -0.5 * water_body.density * water_body.drag * face * below * length(slip) * slip * dt;
        // O arrasto no máximo para a parcela em relação à água.
        let most = share * length(slip);
        let size = length(drag);
        if (size > most && size > 0.0) { drag *= most / size; }
        // `contact_react` dá ao corpo o oposto do impulso que ele "deu": o corpo recebe o empuxo e o arrasto.
        contact_react(owner, p, -(buoyancy * dt + drag), vec3f(0.0));
    }
}
