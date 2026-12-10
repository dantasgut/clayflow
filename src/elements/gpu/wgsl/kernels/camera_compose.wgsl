// Estágio de câmera (spec 007): para cada câmera viva, view (inversa rígida da matriz de mundo do seu Transform),
// projection (perspectiva ou ortográfica, com a razão do canvas ou a fixa), viewProjection e posição de mundo. Com o
// antisserrilhado temporal (spec 034), `projection` e `viewProjection` levam o deslocamento da amostra dentro do pixel
// (translação em clip proporcional a w: vale para perspectiva e ortográfica, e raster e sprites o herdam); sem ele, a
// `unjitteredViewProjection`; a do quadro anterior fica em `previousViewProjection` (a atual no primeiro quadro e no
// corte, `history.x` = 1). As inversas (vista, vista-projeção sem deslocamento) e a vista anterior são calculadas aqui,
// uma vez por quadro (spec 037). O referencial das matrizes é o da câmera ativa (spec 044): a vista dela só gira, a
// posição dela vai em duas partes (`block`, `origin`) e as matrizes do quadro anterior chegam levadas ao referencial
// deste quadro pelo deslocamento exato dela (`motion`). As outras câmeras (as das vistas a mais, US6) ficam no mesmo
// referencial: `block`, `origin` e `motion` são os da ativa, a posição delas nele (`position`) é a diferença exata
// entre as duas câmeras, e a vista leva essa translação — as luzes do quadro, as sombras e a estrutura de raios, que
// estão no referencial da ativa, servem a todas.
// Requer: structs Camera, CameraMatrices, WorldTransform, CameraRecord, CameraInstance, CameraComposeParams; camera,
// xform_rigid, xform_projective, position_block.

@compute @workgroup_size(WORKGROUP_SIZE)
fn camera_compose_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= compose.count) { return; }
    let r = camera_records[camera_list[compose.first + i].record];
    let p = camera_params[r.cameraSlot];
    let w = worlds[r.transformSlot];
    let aspect = select(p.aspect, compose.canvas_aspect, p.aspectMode == 0u);
    let projection = camera_projection(p.projection, p.fov, p.orthoHeight, aspect, p.near, p.far);
    let own = camera_place(w);
    // O referencial: a câmera ativa (a mesma conta sobre a matriz dela; sem ela na lista, a própria câmera).
    var frame = own;
    for (var j = 0u; j < min(compose.count, CAMERA_REFERENCE_SEARCH); j++) {
        let other = camera_records[camera_list[compose.first + j].record];
        if (other.cameraSlot == active_camera.slot) { frame = camera_place(worlds[other.transformSlot]); }
    }
    // A posição desta câmera no referencial: a diferença exata (0 na ativa).
    let at = relative_point(own.block, own.origin, frame.block, frame.origin);
    var world = w.world;
    world[3] = vec4f(0.0, 0.0, 0.0, 1.0);
    camera_publish(r.cameraSlot, p.cut, camera_translated(camera_view(world), -at), projection, frame.block,
        frame.origin, at, p.targetSize, p.view);
    camera_publish_absolute(r.cameraSlot);
    // O referencial do quadro é o da câmera ativa (spec 044).
    if (r.cameraSlot == active_camera.slot) {
        let m = camera_matrices[r.cameraSlot];
        frame_reference[0] = FrameReference(m.block, m.origin, m.motion);
    }
}

/** Quantas câmeras da lista a busca da ativa percorre (teto constante). */
const CAMERA_REFERENCE_SEARCH: u32 = 32u;

/** A posição de uma câmera em duas partes: o bloco e a parte local dentro dele. */
struct CameraPlace {
    block: vec3i,
    origin: vec3f,
}

/** A posição em duas partes com a parte local de volta a [−S/2, S/2) (num filho da hierarquia ela pode ter passado). */
fn camera_place(w: WorldTransform) -> CameraPlace {
    let k = floor(w.world[3].xyz / BLOCK_SIZE + 0.5);
    return CameraPlace(w.block.xyz + vec3i(k), w.world[3].xyz - k * BLOCK_SIZE);
}

/** `m · T(d)`: a matriz `m` aplicada a pontos dados num referencial deslocado de `d`. */
fn camera_translated(m: mat4x4f, d: vec3f) -> mat4x4f {
    var out = m;
    out[3] = m * vec4f(d, 1.0);
    return out;
}

/**
 * O deslocamento da amostra dentro do pixel no quadro `n` desde o corte (spec 034, R3): Halton (2, 3) a partir do
 * índice 1, centrado; xy em NDC (y para cima), zw em pixels do alvo. Sem sequência (`compose.sequence` 0), nenhum.
 */
fn camera_jitter(n: u32, target_size: vec2f) -> vec4f {
    if (compose.sequence == 0u) { return vec4f(0.0); }
    let i = n % compose.sequence + 1u;
    let p = vec2f(sample_halton(i, 2u), sample_halton(i, 3u)) - 0.5;
    // O pixel é o do alvo da câmera: o da vista dela, quando tem (spec 044, US6); senão o do canvas.
    let size = max(select(compose.canvas.xy, target_size, target_size.x > 0.0), vec2f(1.0));
    return vec4f(2.0 * p.x / size.x, -2.0 * p.y / size.y, p.x, p.y);
}

// Publica as matrizes de uma câmera: a anterior sem deslocamento guardada antes de escrever a nova; no primeiro quadro
// (anterior toda zero) ou no corte (a contagem de cortes `cut` da câmera diferente da guardada em `history.z`), a
// anterior é a atual e o histórico recomeça. `history` = (1 no quadro que recomeça, os quadros desde o corte, a contagem
// de cortes): os quadros desde o corte são o relógio de quem sequencia amostras por câmera — o deslocamento da amostra
// daqui, a vez do representante da refração —, contado na GPU.
fn camera_publish(slot: u32, cut: u32, view: mat4x4f, projection: mat4x4f, block: vec3i, origin: vec3f,
    at: vec3f, target_size: vec2f, view_index: u32) {
    let unjittered = projection * view;
    let previous = camera_matrices[slot].unjitteredViewProjection;
    let before_history = camera_matrices[slot].history;
    let fresh = f32(cut) != before_history.z
        || (all(previous[3] == vec4f(0.0)) && all(previous[2] == vec4f(0.0)));
    let since = select(before_history.y + 1.0, 0.0, fresh);
    let jitter = camera_jitter(u32(since), target_size);
    let jittered = camera_shift(projection, jitter.xy);
    // O deslocamento exato do referencial desde o quadro anterior: um ponto daqui está em `p + motion` no referencial
    // do quadro anterior.
    let motion = select(
        relative_point(block, origin, camera_matrices[slot].block.xyz, camera_matrices[slot].origin.xyz),
        vec3f(0.0),
        fresh,
    );
    var before_view = camera_translated(camera_matrices[slot].view, motion);
    if (fresh) { before_view = view; }
    camera_matrices[slot].previousView = before_view;
    camera_matrices[slot].view = view;
    camera_matrices[slot].inverseView = rigid_inverse(view);
    camera_matrices[slot].inverseUnjitteredViewProjection = projective_inverse(unjittered);
    camera_matrices[slot].projection = jittered;
    camera_matrices[slot].viewProjection = jittered * view;
    camera_matrices[slot].position = vec4f(at, 1.0);
    camera_matrices[slot].block = vec4i(block, 0);
    camera_matrices[slot].origin = vec4f(origin, 0.0);
    camera_matrices[slot].motion = vec4f(motion, 0.0);
    // `shift.w`: a câmera é desenhada numa vista do quadro (a ativa, ou a de uma vista com alvo) — 0 fora delas, 1 mais o
    // índice da vista nas outras (1 na principal). Quem serve a todas as vistas de uma vez (a malha adaptativa das
    // superfícies) a conta; quem guarda um dado por vista num pool da cena (o referencial da sombra) o acha por ele.
    let drawn = slot == active_camera.slot || target_size.x > 0.0;
    let index = select(0u, view_index, slot != active_camera.slot);
    camera_matrices[slot].shift = vec4f(0.0, 0.0, 0.0, select(0.0, 1.0 + f32(index), drawn));
    // `select` não aceita matrizes.
    var before = camera_translated(previous, motion);
    if (fresh) { before = unjittered; }
    camera_matrices[slot].previousViewProjection = before;
    camera_matrices[slot].unjitteredViewProjection = unjittered;
    camera_matrices[slot].jitter = jitter;
    camera_matrices[slot].history = vec4f(select(0.0, 1.0, fresh), since, f32(cut), 0.0);
}
