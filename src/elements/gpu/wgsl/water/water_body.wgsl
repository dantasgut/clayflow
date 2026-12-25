// Corpos rígidos na água ampla (spec 050, US7): o empuxo e o arrasto de cada forma de collider com corpo dono que se
// move, somados na reação do corpo (`RigidReaction`, P7) — o `RigidReactionFlow` os aplica à velocidade no fim da
// física do quadro. Cada forma é amostrada numa grade de `WATER_BODY_SIDE`³ pontos no referencial dela; o ponto dentro da
// forma e abaixo da superfície da água leva a parcela dele do volume: o empuxo é o peso da água que ela desloca
// (Arquimedes) e o arrasto, o da pressão dinâmica da água contra a velocidade do ponto (½ ρ Cd A |v| v, com A a face
// da parcela). A parcela cortada pela superfície entra pela fração dela que está abaixo: o corpo que boia assenta sem
// degraus. A água num ponto vem de `water_surface` (o mar, as águas rasas), o nível para a parcela de um casco de
// `water_body_level`, e o que o corpo faz à água vai por `water_body_deposit` (a esteira nas águas rasas).
// Requer: WORKGROUP_SIZE, NONE, contact_reaction (collider_set), position_block, time, water_body (os parâmetros),
// water_surface, water_body_level, water_body_deposit.

// Pontos por lado da grade de amostras de uma forma.
const WATER_BODY_SIDE: u32 = 5u;

// A parcela `n` da grade, no referencial da forma de meias medidas `half` (a parcela mede `cell`).
fn water_body_local(n: u32, half: vec3f, cell: vec3f) -> vec3f {
    let at = vec3u(n % WATER_BODY_SIDE, (n / WATER_BODY_SIDE) % WATER_BODY_SIDE, n / (WATER_BODY_SIDE * WATER_BODY_SIDE));
    return -half + (vec3f(at) + vec3f(0.5)) * cell;
}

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
    // Primeira passada: a água em cada parcela (a fração abaixo da superfície e a velocidade da água). O arrasto e a
    // esteira veem a velocidade com que o corpo de fato andou (com a que ele traz do solver, o corpo parado na água
    // parecia descer: o arrasto o segurava acima do nível de equilíbrio e a esteira somava, a cada quadro, uma água
    // que ele não deslocou).
    var samples: array<vec3f, 125>;
    for (var n = 0u; n < WATER_BODY_SIDE * WATER_BODY_SIDE * WATER_BODY_SIDE; n++) {
        samples[n] = vec3f(-1.0e9, 0.0, 0.0);
        let local = water_body_local(n, half, cell);
        var inside = true;
        if (kind == COLLISION_SHAPE_CONVEX) {
            inside = collision_hull_distance(collision_shape_word(k, COLLISION_WORD_EXTRA), dims.w, local).dist < 0.0;
        } else if (kind != COLLISION_SHAPE_BOX) {
            inside = shape_distance(kind, dims, local).dist < 0.0;
        }
        if (!inside) { continue; }
        // A água no ponto (no mundo): se há, e a velocidade dela.
        let turned = quat_rotate_vec(rot, local);
        let world = block_absolute(anchor, pose.pos + turned);
        let water = water_surface(world);
        if (water.w <= 0.0) { continue; }
        // A fração da parcela abaixo da superfície, sem os limites (a segunda passada precisa de quanto falta ou sobra);
        // a parcela sem água fica com −1e9.
        // A borda: onde a horizontal que sai do centro da forma pela parcela deixa a caixa dela.
        var out = turned.xz;
        if (dot(out, out) < 1.0e-8) {
            // A parcela no eixo da forma: uma direção por parcela (o ângulo áureo).
            let turn = 2.399963 * f32(n);
            out = vec2f(cos(turn), sin(turn));
        }
        out = normalize(out);
        let along = abs(quat_rotate_vec_inv(rot, vec3f(out.x, 0.0, out.y)));
        let exit = min(half.x / max(along.x, 1.0e-6), min(half.y / max(along.y, 1.0e-6), half.z / max(along.z, 1.0e-6)));
        let level = water_body_level(world, block_absolute(anchor, pose.pos).xz + out * exit, out);
        samples[n] = vec3f((level - dot(world, up)) / max(tall, 1e-6) + 0.5, water.y, water.z);
    }
    // A velocidade do centro do corpo: o que ele andou no último passo do solver (`step_shift`) sobre a duração do
    // passo. A velocidade que ele traz do solver tem a gravidade do passo inteiro e ainda não tem o empuxo.
    let travelled = collider_bodies[owner].step_shift.xyz / time.stepDt - collider_bodies[owner].vel.xyz;
    for (var n = 0u; n < WATER_BODY_SIDE * WATER_BODY_SIDE * WATER_BODY_SIDE; n++) {
        let reach = samples[n].x;
        if (reach < -1.0e8) { continue; }
        let p = pose.pos + quat_rotate_vec(rot, water_body_local(n, half, cell));
        let world = block_absolute(anchor, p);
        let speed = collider_owner_velocity(owner, p) + travelled;
        // O quanto a parcela desceu no quadro que passou, em alturas dela; a fração abaixo da superfície agora e antes
        // dessa descida (com a água no nível de agora).
        let sinks = -dot(speed, up) * dt / max(tall, 1e-6);
        let below = clamp(reach, 0.0, 1.0);
        let before = clamp(reach - sinks, 0.0, 1.0);
        if (below <= 0.0 && before <= 0.0) { continue; }
        // A esteira: o volume submerso da parcela e o que ela deslocou ao descer (ou devolveu ao subir).
        water_body_deposit(world, volume * below, volume * (below - before), vec3f(0.0));
        if (below <= 0.0) { continue; }
        // O empuxo é o do fim do quadro que vem (o que a parcela afunda nele desloca mais água): com o do começo, a
        // força chegava um quadro atrasada, e o casco e a água trocavam cada vez mais energia.
        let wet = volume * clamp(reach + sinks, 0.0, 1.0);
        let buoyancy = water_body.density * g * wet * up;
        let slip = speed - vec3f(samples[n].y, 0.0, samples[n].z);
        var drag = -0.5 * water_body.density * water_body.drag * face * below * length(slip) * slip * dt;
        // O arrasto no máximo para a parcela em relação à água.
        let most = share * length(slip);
        let size = length(drag);
        if (size > most && size > 0.0) { drag *= most / size; }
        // `contact_react` dá ao corpo o oposto do impulso que ele "deu": o corpo recebe o empuxo e o arrasto.
        contact_react(owner, p, -(buoyancy * dt + drag), vec3f(0.0));
        // A esteira: a água recebe o oposto do arrasto.
        water_body_deposit(world, 0.0, 0.0, -drag);
    }
}
