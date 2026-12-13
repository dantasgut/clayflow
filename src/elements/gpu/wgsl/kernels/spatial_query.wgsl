// As consultas espaciais contra os colliders da cena (P9): o raio e a esfera lançados (`RayQuery`) e o controlador de
// personagem (`CharacterController`). Os colliders são os da tabela das formas (`collider_set.wgsl`: planos, caixas,
// esferas, cápsulas, cilindros, cones, cascos, composições, superfícies e malhas, com a pose dos corpos donos), no
// referencial da âncora, achados pela grade das formas (spec 046, R14): nada percorre todos os colliders.
// Requer: structs RayQuery, RayQueryHit, CharacterInput, CharacterState, Transform, SpatialQueryParams; collider_set;
// position_block; pool_live; time.

// Trechos do raio: cada um junta as formas perto dele pela grade das formas (a mesma estrutura dos pares; spec 046,
// R14). O raio para no primeiro trecho com toque: uma forma de outro trecho não chega antes do fim deste.
const QUERY_SEGMENTS: u32 = 8u;
// Avanços, no máximo, contra cada forma (o avanço conservador na distância exata dela).
const QUERY_SHAPE_STEPS: u32 = 64u;
// Esferas ao longo do eixo da cápsula do personagem, rodadas de saída dos sólidos e subdivisões do movimento.
const CHARACTER_SPHERES: u32 = 5u;
const CHARACTER_ROUNDS: u32 = 4u;
const CHARACTER_MAX_SUBSTEPS: u32 = 16u;

// A distância (descontada a folga da forma) e a normal da forma mais perto de `p`, entre as que chegam a `reach` dele —
// a consulta "formas perto do ponto" (spec 046, R14); 3e38 sem nenhuma. A normal é a da própria forma.
fn query_near(p: vec3f, reach: f32) -> ColliderHit {
    var best = ColliderHit(3.0e38, vec3f(0.0, 1.0, 0.0));
    var near = collision_near_begin(p, reach);
    while (collision_near_next(&near)) {
        let c = collider_set_contact(near.shape, p);
        let d = c.hit.dist - c.margin;
        if (d < best.dist) { best = ColliderHit(d, c.hit.normal); }
    }
    return best;
}

// O intervalo do raio `start + dir · t` dentro da caixa da forma `k` alargada por `pad` (entrada > saída: não toca; a
// forma sem caixa finita, como o plano, dá o raio inteiro).
fn query_slab(k: u32, start: vec3f, dir: vec3f, pad: f32) -> vec2f {
    let block = collision_shape_block(k);
    let anchor = collider_counts.anchor.xyz;
    let lo = relative_point(block, collision_shape_vec(k, COLLISION_WORD_MIN), anchor, vec3f(0.0)) - vec3f(pad);
    let hi = relative_point(block, collision_shape_vec(k, COLLISION_WORD_MAX), anchor, vec3f(0.0)) + vec3f(pad);
    if (any(lo > hi)) { return vec2f(0.0, 3.0e38); }
    let inv = 1.0 / select(dir, vec3f(1e-30), abs(dir) < vec3f(1e-30));
    let a = (lo - start) * inv;
    let b = (hi - start) * inv;
    let near = min(a, b);
    let far = max(a, b);
    return vec2f(max(max(near.x, near.y), near.z), min(min(far.x, far.y), far.z));
}

// O primeiro toque do raio (ou da esfera de raio `radius`) com a forma `k` em `[t0, t1]`: o tempo e a normal (tempo
// negativo: nenhum). O plano, pela conta direta; as outras formas, por avanço conservador na distância exata da forma —
// a distância a ela é o quanto o raio anda sem tocá-la.
fn query_shape_hit(k: u32, start: vec3f, dir: vec3f, radius: f32, t0: f32, t1: f32) -> vec4f {
    if (collision_shape_word(k, COLLISION_WORD_TYPE) == COLLISION_SHAPE_PLANE) {
        let h = collider_hit_plane(k, start);
        let dn = dot(h.normal, dir);
        // Começa encostado: toca já; afastando-se ou paralelo, nunca.
        if (h.dist - radius <= 0.0) { return select(vec4f(-1.0), vec4f(h.normal, t0), t0 == 0.0); }
        if (dn >= 0.0) { return vec4f(-1.0); }
        let t = (h.dist - radius) / -dn;
        return select(vec4f(-1.0), vec4f(h.normal, t), t >= t0 && t <= t1);
    }
    let first = collider_set_contact(k, start);
    let span = query_slab(k, start, dir, radius + first.margin);
    var t = max(t0, span.x);
    let end = min(t1, span.y);
    if (t > end) { return vec4f(-1.0); }
    for (var s = 0u; s < QUERY_SHAPE_STEPS; s++) {
        let c = collider_set_contact(k, start + dir * t);
        let d = c.hit.dist - c.margin - radius;
        // Encostou: a folga cresce com a distância (a precisão do f32).
        if (d < 1e-4 * max(1.0, t)) { return vec4f(c.hit.normal, t); }
        t += d;
        if (t > end) { break; }
    }
    return vec4f(-1.0);
}

// O raio (ou a esfera de raio `direction.w`) de cada consulta: trecho a trecho, as formas perto do trecho (na camada
// que a máscara da consulta aceita) e, de cada uma, o primeiro toque exato; o menor tempo é o acerto.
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
    let anchor = collider_counts.anchor.xyz;
    let start = relative_point(q.block.xyz, q.origin.xyz, anchor, vec3f(0.0));
    let piece = reach / f32(QUERY_SEGMENTS);
    var best = vec4f(-1.0);
    for (var seg = 0u; seg < QUERY_SEGMENTS && best.w < 0.0; seg++) {
        let t0 = piece * f32(seg);
        let t1 = select(piece * f32(seg + 1u), reach, seg + 1u == QUERY_SEGMENTS);
        let a = start + dir * t0;
        let b = start + dir * t1;
        var near = collision_box_begin(min(a, b) - vec3f(radius), max(a, b) + vec3f(radius), anchor);
        var limit = t1;
        while (collision_near_next(&near)) {
            let k = near.shape;
            if ((collision_shape_word(k, COLLISION_WORD_LAYER) & q.mask) == 0u) { continue; }
            let hit = query_shape_hit(k, start, dir, radius, t0, limit);
            if (hit.w >= 0.0) {
                best = hit;
                limit = hit.w;
            }
        }
    }
    if (best.w < 0.0) {
        ray_hits[i] = RayQueryHit(vec4f(q.origin.xyz + dir * reach, -1.0), vec4f(0.0));
        return;
    }
    ray_hits[i] = RayQueryHit(vec4f(q.origin.xyz + dir * best.w, best.w), vec4f(best.xyz, 1.0));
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
                let h = query_near(c, radius);
                let d = h.dist;
                if (d >= radius) { continue; }
                let n = h.normal;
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
