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
    var best_shape = NONE;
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
                best_shape = k;
                limit = hit.w;
            }
        }
    }
    if (best.w < 0.0) {
        ray_hits[i] = RayQueryHit(vec4f(q.origin.xyz + dir * reach, -1.0), vec4f(0.0), NONE, NONE, 0u, 0u);
        return;
    }
    // O que acertou (C17): a entidade do colisor e o tipo da forma.
    ray_hits[i] = RayQueryHit(
        vec4f(q.origin.xyz + dir * best.w, best.w), vec4f(best.xyz, 1.0),
        collision_shape_word(best_shape, COLLISION_WORD_ENTITY), collision_shape_word(best_shape, COLLISION_WORD_TYPE),
        0u, 0u,
    );
}

// O contato de uma esfera da cápsula do personagem: a distância à superfície mais próxima, a normal para fora dela e o
// corpo dono (`COLLIDER_NO_OWNER` sem). A cápsula do próprio personagem (a entidade `skip`) fica de fora.
struct CharacterHit {
    dist: f32,
    normal: vec3f,
    owner: u32,
}

fn character_nearest(p: vec3f, reach: f32, skip: u32) -> CharacterHit {
    var best = CharacterHit(3.0e38, vec3f(0.0, 1.0, 0.0), COLLIDER_NO_OWNER);
    var near = collision_near_begin(p, reach);
    while (collision_near_next(&near)) {
        if (skip != NONE && collision_shape_word(near.shape, COLLISION_WORD_ENTITY) == skip) { continue; }
        let c = collider_set_contact(near.shape, p);
        let d = c.hit.dist - c.margin;
        if (d < best.dist) { best = CharacterHit(d, c.hit.normal, c.owner); }
    }
    return best;
}

// A cápsula em `p` não toca nada que a empurre de lado (o que ela teria de subir): cada esfera fora dos sólidos, menos
// o chão em que se fica de pé.
fn character_free(p: vec3f, radius: f32, half: f32, walkable: f32, skip: u32) -> bool {
    for (var k = 0u; k < CHARACTER_SPHERES; k++) {
        let along = (f32(k) / f32(CHARACTER_SPHERES - 1u) * 2.0 - 1.0) * half;
        let h = character_nearest(p + vec3f(0.0, along, 0.0), radius, skip);
        if (h.dist < radius * 0.98 && h.normal.y < walkable) { return false; }
    }
    return true;
}

// O personagem de cada controlador: a velocidade pedida mais a gravidade, o movimento em pedaços menores que o raio e,
// a cada pedaço, a saída dos sólidos esfera a esfera da cápsula. No chão em que se pode ficar de pé (a normal acima do
// limite de inclinação) ele é levantado na vertical e não escorrega; na parede e na rampa íngreme, sai pela horizontal
// e desliza. A posição vai para o estado e para o `Transform` da entidade.
// O personagem e os corpos (C16): o chão que se move o leva (a velocidade do ponto em que ele pisa, do corpo dono, soma
// ao quadro); o corpo que ele empurra recebe o impulso da velocidade que a parede tirou dele (a massa do personagem
// reduzida vezes a aproximação, até a força dos pés, pela reação nos corpos rígidos, P7), e o corpo em que ele pisa, o
// peso dele; o degrau até a altura declarada ele sobe — a esfera de baixo bate numa parede e a cápsula levantada fica
// livre — e, no fim do quadro, desce até pousar (também o degrau que desce).
@compute @workgroup_size(WORKGROUP_SIZE)
fn spatial_character_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= arrayLength(&character_inputs) || i >= arrayLength(&character_states)) { return; }
    if (!pool_live(character_live[i >> 5u], i)) { return; }
    let dt = f32(time.steps) * time.stepDt;
    if (dt <= 0.0) { return; }
    collider_time = 0.0;
    collider_back = 0.0;
    let input = character_inputs[i];
    let radius = input.shape.x;
    let half = input.shape.y;
    let walkable = input.shape.z;
    let gravity = query_params.gravity.xyz * input.shape.w;
    let mass = input.body.x;
    let step = input.body.y;
    let push = input.body.z;
    let skip = input.capsule;
    var s = character_states[i];
    let start = relative_point(s.block.xyz, s.pos.xyz, collider_counts.anchor.xyz, vec3f(0.0));
    var p = start;
    var grounded = s.vel.w > 0.5;
    // O chão do quadro anterior, se ele se move: leva o personagem com a velocidade do ponto em que ele pisa.
    let floor_owner = u32(max(s.block.w, 0)) - 1u;
    if (grounded && s.block.w > 0 && collider_owner_moves(floor_owner)) {
        p += collider_owner_velocity(floor_owner, p - vec3f(0.0, half + radius, 0.0)) * dt;
    }
    // A horizontal é a pedida; a vertical é a do estado (a queda), ou a pedida sem gravidade.
    var v = vec3f(input.walk.x, select(input.walk.y, s.vel.y, input.shape.w != 0.0), input.walk.z);
    if (grounded && input.walk.w > 0.0) { v.y = input.walk.w; }
    v += gravity * dt;
    let pieces = clamp(u32(ceil(length(v) * dt / (0.5 * radius))), 1u, CHARACTER_MAX_SUBSTEPS);
    let piece_dt = dt / f32(pieces);
    let was_grounded = grounded;
    grounded = false;
    var ground = COLLIDER_NO_OWNER;
    var stepped = false;
    for (var piece = 0u; piece < pieces; piece++) {
        p += v * piece_dt;
        for (var round = 0u; round < CHARACTER_ROUNDS; round++) {
            for (var k = 0u; k < CHARACTER_SPHERES; k++) {
                let along = (f32(k) / f32(CHARACTER_SPHERES - 1u) * 2.0 - 1.0) * half;
                let c = p + vec3f(0.0, along, 0.0);
                let h = character_nearest(c, radius, skip);
                let d = h.dist;
                if (d >= radius) { continue; }
                let n = h.normal;
                if (n.y >= walkable) {
                    // O chão: sobe na vertical até sair (sem escorregar para o lado) e para de cair.
                    p.y += (radius - d) / n.y;
                    v.y = max(v.y, 0.0);
                    grounded = true;
                    ground = h.owner;
                } else {
                    // O degrau: a esfera de baixo bate e a cápsula levantada da altura dele cabe meio raio à frente, por
                    // cima dele (o obstáculo mais alto a barra: a borda arredondada dos pés não sobe por ele) — sobe, uma vez no
                    // quadro (senão, rodada a rodada, subiria o que fosse); a descida até pousar é a do fim do quadro.
                    let ahead = -vec3f(n.x, 0.0, n.z) / max(length(n.xz), 1e-4);
                    if (!stepped && k == 0u && step > 0.0 && (was_grounded || grounded)
                        && character_free(p + vec3f(0.0, step, 0.0) + 0.5 * radius * ahead, radius, half, walkable, skip)) {
                        p.y += step;
                        stepped = true;
                        continue;
                    }
                    // A parede e a rampa íngreme demais: a saída e o deslize são pela horizontal da normal — sair pela
                    // normal inteira levantaria o personagem, e ele subiria a rampa escorregando para cima.
                    var out = n;
                    let flat = length(n.xz);
                    if (n.y > 0.0 && flat > 1e-4) { out = vec3f(n.x, 0.0, n.z) / flat; }
                    p += (radius - d) / max(dot(out, n), 0.2) * out;
                    let vb = collider_owner_velocity(h.owner, c);
                    let vn = dot(v - vb, out);
                    if (vn < 0.0) {
                        v -= vn * out;
                        // O empurrão: o choque sem quique de duas massas (a reduzida, m M / (m + M), vezes a aproximação),
                        // no máximo o que os pés do personagem aguentam no quadro (`push`, N).
                        if (mass > 0.0 && collider_owner_moves(h.owner)) {
                            let reduced = mass / (1.0 + mass * collider_bodies[h.owner].pos.w);
                            let j = min(reduced * -vn, push * piece_dt);
                            contact_react(h.owner, c - out * radius, j * out, vec3f(0.0));
                        }
                    }
                }
            }
        }
    }
    // A descida até o chão (o degrau subido, ou o que desce): quem estava no chão e não caiu volta a ele se ele está a até
    // a altura do degrau embaixo dos pés.
    if (!grounded && (was_grounded || stepped) && v.y <= 0.0 && step > 0.0) {
        let probe = step / 8.0;
        var down = p;
        for (var t = 0u; t < 9u; t++) {
            let h = character_nearest(down - vec3f(0.0, half, 0.0), radius, skip);
            if (h.dist < radius && h.normal.y >= walkable) {
                p = down + vec3f(0.0, (radius - h.dist) / h.normal.y, 0.0);
                v.y = 0.0;
                grounded = true;
                ground = h.owner;
                break;
            }
            down -= vec3f(0.0, probe, 0.0);
        }
    }
    // O peso no corpo em que ele pisa (o quadro inteiro).
    if (grounded && mass > 0.0 && collider_owner_moves(ground)) {
        contact_react(ground, p - vec3f(0.0, half + radius, 0.0), -mass * gravity * dt, vec3f(0.0));
    }
    // A mesma posição em duas partes: o deslocamento do quadro somado à parte local, de volta ao bloco dela.
    var local = s.pos.xyz + (p - start);
    let shift = vec3i(floor(local / BLOCK_SIZE));
    local -= vec3f(shift) * BLOCK_SIZE;
    let block = s.block.xyz + shift;
    // `block.w`: o corpo do chão mais um (zero sem chão de corpo).
    let floor_word = select(0, i32(ground) + 1, grounded && ground != COLLIDER_NO_OWNER);
    character_states[i].pos = vec4f(local, s.pos.w);
    character_states[i].block = vec4i(block, floor_word);
    character_states[i].vel = vec4f(v, select(0.0, 1.0, grounded));
    character_transforms[input.transform].position = vec4f(local, 1.0);
    character_transforms[input.transform].block = vec4i(block, 0);
}
