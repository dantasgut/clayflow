// As consultas espaciais contra os colliders da cena (P9): o raio e a esfera lançados (`RayQuery`) e o controlador de
// personagem (`CharacterController`). Os colliders são os do conjunto (`collider_set.wgsl`: planos, caixas, esferas,
// superfícies e malhas, com a pose dos corpos donos), no referencial da âncora do conjunto.
// Requer: structs RayQuery, RayQueryHit, CharacterInput, CharacterState, Transform, SpatialQueryParams; collider_set;
// position_block; pool_live; time.

// Passos da marcha do raio, no máximo.
const QUERY_MARCH_STEPS: u32 = 192u;
// Esferas ao longo do eixo da cápsula do personagem, rodadas de saída dos sólidos e subdivisões do movimento.
const CHARACTER_SPHERES: u32 = 5u;
const CHARACTER_ROUNDS: u32 = 4u;
const CHARACTER_MAX_SUBSTEPS: u32 = 16u;

// A normal dos colliders em `p`: o gradiente da distância, por diferenças centrais de passo `e`.
fn query_normal(p: vec3f, e: f32) -> vec3f {
    let g = vec3f(
        collider_set_distance(p + vec3f(e, 0.0, 0.0)) - collider_set_distance(p - vec3f(e, 0.0, 0.0)),
        collider_set_distance(p + vec3f(0.0, e, 0.0)) - collider_set_distance(p - vec3f(0.0, e, 0.0)),
        collider_set_distance(p + vec3f(0.0, 0.0, e)) - collider_set_distance(p - vec3f(0.0, 0.0, e)),
    );
    let len = length(g);
    return select(vec3f(0.0, 1.0, 0.0), g / len, len > 1e-12);
}

// O raio (ou a esfera de raio `direction.w`) de cada consulta, pela marcha de esferas: avança a distância livre até os
// colliders a cada passo, até encostar ou passar do alcance (`origin.w`).
@compute @workgroup_size(WORKGROUP_SIZE)
fn spatial_ray_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= arrayLength(&ray_queries) || i >= arrayLength(&ray_hits)) { return; }
    if (!pool_live(ray_live[i >> 5u], i)) { return; }
    collider_time = 0.0;
    let q = ray_queries[i];
    let dir = q.direction.xyz;
    let radius = q.direction.w;
    let reach = q.origin.w;
    let start = relative_point(q.block.xyz, q.origin.xyz, collider_counts.anchor.xyz, vec3f(0.0));
    var t = 0.0;
    var found = false;
    for (var k = 0u; k < QUERY_MARCH_STEPS; k++) {
        let d = collider_set_distance(start + dir * t) - radius;
        // Encostou: a folga cresce com a distância (a precisão do f32).
        if (d < 1e-4 * max(1.0, t)) {
            found = true;
            break;
        }
        t += d;
        if (t > reach) { break; }
    }
    if (!found || t > reach) {
        ray_hits[i] = RayQueryHit(vec4f(q.origin.xyz + dir * reach, -1.0), vec4f(0.0));
        return;
    }
    let n = query_normal(start + dir * t, max(1e-3, 1e-4 * t));
    ray_hits[i] = RayQueryHit(vec4f(q.origin.xyz + dir * t, t), vec4f(n, 1.0));
}

// O personagem de cada controlador: a velocidade pedida mais a gravidade, o movimento em pedaços menores que o raio e,
// a cada pedaço, a saída dos sólidos esfera a esfera da cápsula. No chão em que se pode ficar de pé (a normal acima do
// limite de inclinação) ele é levantado na vertical e não escorrega; na parede e na rampa íngreme, sai pela horizontal
// e desliza. A posição vai para o estado e para o `Transform` da entidade.
@compute @workgroup_size(WORKGROUP_SIZE)
fn spatial_character_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= arrayLength(&character_inputs) || i >= arrayLength(&character_states)) { return; }
    if (!pool_live(character_live[i >> 5u], i)) { return; }
    let dt = f32(time.steps) * time.stepDt;
    if (dt <= 0.0) { return; }
    collider_time = 0.0;
    let input = character_inputs[i];
    let radius = input.shape.x;
    let half = input.shape.y;
    let walkable = input.shape.z;
    let gravity = query_params.gravity.xyz * input.shape.w;
    var s = character_states[i];
    let start = relative_point(s.block.xyz, s.pos.xyz, collider_counts.anchor.xyz, vec3f(0.0));
    var p = start;
    var grounded = s.vel.w > 0.5;
    // A horizontal é a pedida; a vertical é a do estado (a queda), ou a pedida sem gravidade.
    var v = vec3f(input.walk.x, select(input.walk.y, s.vel.y, input.shape.w != 0.0), input.walk.z);
    if (grounded && input.walk.w > 0.0) { v.y = input.walk.w; }
    v += gravity * dt;
    let pieces = clamp(u32(ceil(length(v) * dt / (0.5 * radius))), 1u, CHARACTER_MAX_SUBSTEPS);
    let piece_dt = dt / f32(pieces);
    grounded = false;
    for (var piece = 0u; piece < pieces; piece++) {
        p += v * piece_dt;
        for (var round = 0u; round < CHARACTER_ROUNDS; round++) {
            for (var k = 0u; k < CHARACTER_SPHERES; k++) {
                let along = (f32(k) / f32(CHARACTER_SPHERES - 1u) * 2.0 - 1.0) * half;
                let c = p + vec3f(0.0, along, 0.0);
                let d = collider_set_distance(c);
                if (d >= radius) { continue; }
                let n = query_normal(c, 0.1 * radius);
                if (n.y >= walkable) {
                    // O chão: sobe na vertical até sair (sem escorregar para o lado) e para de cair.
                    p.y += (radius - d) / n.y;
                    v.y = max(v.y, 0.0);
                    grounded = true;
                } else {
                    // A parede e a rampa íngreme demais: a saída e o deslize são pela horizontal da normal — sair pela
                    // normal inteira levantaria o personagem, e ele subiria a rampa escorregando para cima.
                    var out = n;
                    let flat = length(n.xz);
                    if (n.y > 0.0 && flat > 1e-4) { out = vec3f(n.x, 0.0, n.z) / flat; }
                    p += (radius - d) / max(dot(out, n), 0.2) * out;
                    let vn = dot(v, out);
                    if (vn < 0.0) { v -= vn * out; }
                }
            }
        }
    }
    // A mesma posição em duas partes: o deslocamento do quadro somado à parte local, de volta ao bloco dela.
    var local = s.pos.xyz + (p - start);
    let shift = vec3i(floor(local / BLOCK_SIZE));
    local -= vec3f(shift) * BLOCK_SIZE;
    let block = s.block.xyz + shift;
    character_states[i].pos = vec4f(local, s.pos.w);
    character_states[i].block = vec4i(block, 0);
    character_states[i].vel = vec4f(v, select(0.0, 1.0, grounded));
    character_transforms[input.transform].position = vec4f(local, 1.0);
    character_transforms[input.transform].block = vec4i(block, 0);
}
