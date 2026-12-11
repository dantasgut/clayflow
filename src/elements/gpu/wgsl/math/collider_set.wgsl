// Conjunto de colliders (spec 005, R17): a GEOMETRIA DO CONTATO, a mesma para todos os solvers — pools tipados de
// plano, caixa, esfera e superfície (spec 010), com a pose dos colliders dinâmicos vinda do corpo dono. Responde só à
// pergunta geométrica: a que distância um ponto está de cada collider, com que normal, de quem é o collider e com que
// velocidade a superfície dele anda ali (`collider_set_contact`, `collider_owner_velocity`), e as consultas sobre o
// conjunto (a menor distância, o trajeto, o corpo mais próximo). O que o corpo faz com o contato — restituição,
// deslizamento, adesão, o impulso devolvido ao sólido — é a mecânica dos corpos, de cada solver: `contact_response`,
// `contact_reaction`, `fluid_boundary`, `fluid_adhesion`. O `CollisionScene` (C3) fornece as fontes dos recursos
// (`colliderResources`, spec 031). Quem percorre os colliders o faz pelas formas perto do ponto (`collision_near`,
// spec 046), e a geometria de cada um — o tipo, o centro, as medidas, o dono — vem da tabela de formas: os pools dos
// colliders não são ligados aqui. O colisor de malha é um colisor de superfície (P2: o campo de distância assado dos
// triângulos).
//
// Requer: structs `CollisionScene` e `RigidBody` (gerados dos schemas); `collision_near.wgsl`; `quat.wgsl`;
// `sdf.wgsl`; `surface_collider_hit.wgsl`.


// O referencial das contas é o da âncora do domínio das partículas (spec 044, `collider_counts.anchor`): a pose dos
// colliders e o plano chegam a ele pela diferença exata; a superfície (no mundo absoluto) recebe o ponto em f32.

// Collider sem corpo dono: o centro é a posição de mundo, sem rotação.
const COLLIDER_NO_OWNER: u32 = NONE;

// As formas a até `reach` do ponto `p` do referencial da âncora (`collision_near_next` avança; `.shape` é o collider
// na numeração comum). Com poucas formas na cena, todas, na ordem da numeração.
fn collision_near_begin(p: vec3f, reach: f32) -> CollisionCursor {
    return collision_near_begin_at(p, collider_counts.anchor.xyz, reach);
}

struct ColliderPose {
    pos: vec3f,
    rot: vec4f,
}

// Início do campo do colisor de superfície i no pool (até 16, no uniforme de contagens).
fn surface_collider_first(i: u32) -> u32 {
    let firsts = array<vec4u, 4>(
        collider_counts.surface_first0,
        collider_counts.surface_first1,
        collider_counts.surface_first2,
        collider_counts.surface_first3,
    );
    return firsts[i / 4u][i % 4u];
}

// O tempo que falta da iteração de quem consulta até o fim do quadro (P7): o kernel hospedeiro o define junto com
// `collider_time` (`collider_back = time_step(time.steps) − collider_time`); 0 (o padrão) dá a pose do fim do quadro.
var<private> collider_back: f32;

fn collider_owner_remaining() -> f32 {
    return max(collider_back, 0.0);
}

// O estático e o corpo dono no referencial da âncora (spec 044): a diferença exata dos blocos.
fn collider_pose(owner: u32, center_local: vec3f, block: vec3i) -> ColliderPose {
    let anchor = collider_counts.anchor.xyz;
    if (owner == COLLIDER_NO_OWNER) {
        return ColliderPose(relative_point(block, center_local, anchor, vec3f(0.0)), vec4f(0.0, 0.0, 0.0, 1.0));
    }
    var body_pos = relative_point(collider_bodies[owner].block.xyz, collider_bodies[owner].pos_pred.xyz, anchor,
        vec3f(0.0));
    var body_rot = collider_bodies[owner].rot_pred;
    // O corpo no tempo da iteração de quem consulta (P7): o solver rígido já levou o corpo ao fim do quadro, e quem roda
    // em substeps o veria saltar um quadro inteiro no primeiro — a pose volta pela velocidade o tempo que falta até o
    // fim do quadro. O corpo fixo e a consulta no fim do quadro ficam com a pose como está.
    let back = collider_owner_remaining();
    if (back > 0.0 && collider_bodies[owner].pos.w > 0.0) {
        let w = collider_bodies[owner].omega.xyz;
        body_pos -= back * collider_bodies[owner].vel.xyz;
        // q(t − back) ≈ q − ½·back·(ω ⊗ q).
        body_rot = normalize(body_rot - 0.5 * back * vec4f(w * body_rot.w + cross(w, body_rot.xyz), -dot(w, body_rot.xyz)));
    }
    return ColliderPose(body_pos + quat_rotate_vec(body_rot, center_local), body_rot);
}

// Plano em espaço de mundo (como na narrowphase): f(p) = dot(p, n) − offset. `k`: a forma na tabela.
fn collider_hit_plane(k: u32, p: vec3f) -> ColliderHit {
    let plane = collision_shape_vec4(k, COLLISION_WORD_DIMS);
    let n = normalize(plane.xyz);
    return ColliderHit(sdf_plane(p, n, collider_plane_offset(plane.w, n)), n);
}

// O deslocamento do plano `dot(p, n) = offset` (no mundo) no referencial da âncora (spec 044): `offset − n · (âncora ·
// S)`, pela conta inteira exata. Na âncora 0, o próprio deslocamento.
fn collider_plane_offset(offset: f32, n: vec3f) -> f32 {
    let anchor = collider_counts.anchor.xyz;
    if (all(anchor == vec3i(0))) { return offset; }
    var s = wi_neg(wi_fixed(offset, WI_FRAC));
    for (var a = 0u; a < 3u; a++) {
        s = wi_add(s, wi_mul_f32(wi_position(anchor[a], 0.0), n[a]));
    }
    return -wi_to_f32(s);
}

// O colisor de superfície `first` no ponto `p` do referencial da âncora (spec 044): a superfície está no mundo absoluto.
fn collider_surface_hit(first: u32, p: vec3f) -> ColliderHit {
    return collider_hit_surface(first, block_absolute(collider_counts.anchor.xyz, p));
}

// A pose da forma `k` da tabela no referencial da âncora: a do corpo dono (ou a do bloco, parada) com o centro da
// forma; a rotação é a do corpo.
fn collider_shape_pose(k: u32) -> ColliderPose {
    return collider_pose(collision_shape_owner(k), collision_shape_vec(k, COLLISION_WORD_CENTER),
        collision_shape_block(k));
}

// A forma `k` (caixa, cápsula, cilindro, cone, casco) no ponto `p`: o ponto vai ao referencial da forma — o do corpo
// e, nas formas com rotação própria, a dela — e a direção volta ao da âncora (`collision_shapes.wgsl`; o casco,
// `collision_hull.wgsl`).
fn collider_hit_shape(k: u32, kind: u32, p: vec3f) -> ColliderHit {
    let pose = collider_shape_pose(k);
    let dims = collision_shape_vec4(k, COLLISION_WORD_DIMS);
    var rot = pose.rot;
    // A rotação própria (a identidade nas formas que seguem o corpo: a conta delas fica a mesma).
    let own = collision_shape_vec4(k, COLLISION_WORD_ROTATION);
    if (any(own.xyz != vec3f(0.0))) { rot = quat_mul(rot, own); }
    let local = quat_rotate_vec_inv(rot, p - pose.pos);
    var hit: ColliderHit;
    if (kind == COLLISION_SHAPE_CONVEX) {
        hit = collision_hull_distance(collision_shape_word(k, COLLISION_WORD_EXTRA), dims.w, local);
    } else {
        hit = shape_distance(kind, dims, local);
    }
    return ColliderHit(hit.dist, normalize(quat_rotate_vec(rot, hit.normal)));
}

fn collider_hit_box(k: u32, p: vec3f) -> ColliderHit {
    return collider_hit_shape(k, COLLISION_SHAPE_BOX, p);
}

fn collider_hit_sphere(k: u32, p: vec3f) -> ColliderHit {
    let pose = collider_shape_pose(k);
    let r    = p - pose.pos;
    let len  = length(r);
    let n    = select(vec3f(0.0, 1.0, 0.0), r / len, len > 1e-8);
    return ColliderHit(sdf_sphere(r, collision_shape_vec4(k, COLLISION_WORD_DIMS).x), n);
}

// O centro do corpo dono no referencial da âncora.
fn collider_owner_center(owner: u32) -> vec3f {
    return relative_point(collider_bodies[owner].block.xyz, collider_bodies[owner].pos_pred.xyz,
        collider_counts.anchor.xyz, vec3f(0.0)) - collider_owner_remaining() * collider_bodies[owner].vel.xyz;
}

// A velocidade do collider no ponto `p`: a do corpo dono (linear mais a de rotação); zero no estático.
fn collider_owner_velocity(owner: u32, p: vec3f) -> vec3f {
    if (owner == COLLIDER_NO_OWNER) { return vec3f(0.0); }
    return collider_bodies[owner].vel.xyz
        + cross(collider_bodies[owner].omega.xyz, p - collider_owner_center(owner));
}

// O collider tem um corpo que se move (dono com massa)?
fn collider_owner_moves(owner: u32) -> bool {
    if (owner == COLLIDER_NO_OWNER) { return false; }
    return collider_bodies[owner].pos.w > 0.0;
}

// ── O contato de um ponto com cada collider do conjunto ───────────────────────────────────────────────────────────
// Os colliders numa só numeração, a da tabela de formas: planos, caixas, esferas, cápsulas, cilindros, cones, as sem
// pool de tipo (o casco convexo, as filhas das composições), superfícies.

// O contato do ponto com um collider: a distância com sinal e a normal (`hit`), o corpo dono (`COLLIDER_NO_OWNER` no
// estático) e a margem do collider (a folga do campo assado da superfície; 0 nas formas analíticas) — quem empurra
// para fora soma a margem ao raio, quem mede a distância a desconta.
struct ColliderContact {
    hit: ColliderHit,
    owner: u32,
    margin: f32,
}

// O corpo dono do collider `k` (sem a conta da distância).
fn collider_set_owner(k: u32) -> u32 {
    return collision_shape_owner(k);
}

fn collider_set_contact(k: u32, p: vec3f) -> ColliderContact {
    let kind = collision_shape_word(k, COLLISION_WORD_TYPE);
    if (kind == COLLISION_SHAPE_PLANE) {
        return ColliderContact(collider_hit_plane(k, p), COLLIDER_NO_OWNER, 0.0);
    }
    if (kind == COLLISION_SHAPE_BOX) {
        return ColliderContact(collider_hit_box(k, p), collision_shape_owner(k), 0.0);
    }
    if (kind == COLLISION_SHAPE_SPHERE) {
        return ColliderContact(collider_hit_sphere(k, p), collision_shape_owner(k), 0.0);
    }
    if (kind != COLLISION_SHAPE_SURFACE) {
        return ColliderContact(collider_hit_shape(k, kind, p), collision_shape_owner(k), 0.0);
    }
    let first = surface_collider_first(collision_shape_word(k, COLLISION_WORD_SLOT));
    return ColliderContact(collider_surface_hit(first, p), COLLIDER_NO_OWNER, surface_collider_margin(first));
}

// O contato de um ponto de raio `radius` com a forma corrente da consulta `near` (contrato da fase de contato, spec
// 046): o ponto na superfície da forma, a normal dela para o ponto e a profundidade (positiva com penetração). Só
// geometria: a resposta é de quem chama.
struct CollisionContact {
    point: vec3f,
    depth: f32,
    normal: vec3f,
    feature: u32,
    a: u32,
    b: u32,
}

fn collision_contact_at(near: CollisionCursor, p: vec3f, radius: f32) -> CollisionContact {
    let c = collider_set_contact(near.shape, p);
    let dist = c.hit.dist - c.margin;
    return CollisionContact(p - dist * c.hit.normal, radius - dist, c.hit.normal, 0u, NONE, near.shape);
}

// Menor distância com sinal de `p` aos colliders (plano, caixa, esfera, superfície) cuja caixa chega a `reach` dele;
// 3e38 sem nenhum.
fn collider_set_distance_within(p: vec3f, reach: f32) -> f32 {
    var d = 3.0e38;
    var near = collision_near_begin(p, reach);
    while (collision_near_next(&near)) {
        let c = collider_set_contact(near.shape, p);
        d = min(d, c.hit.dist - c.margin);
    }
    return d;
}

// Menor distância com sinal de `p` a todos os colliders; 3e38 sem nenhum.
fn collider_set_distance(p: vec3f) -> f32 {
    return collider_set_distance_within(p, 3.0e38);
}

// O corpo que se move mais perto de `p`, do lado de fora e a menos de `reach` da superfície dele, com a normal dela
// (`owner` = `COLLIDER_NO_OWNER` sem nenhum).
struct ColliderBodyHit {
    owner: u32,
    normal: vec3f,
}

fn collider_set_nearest_body(p: vec3f, reach: f32) -> ColliderBodyHit {
    var best = reach;
    var out = ColliderBodyHit(COLLIDER_NO_OWNER, vec3f(0.0, 1.0, 0.0));
    var near = collision_near_begin(p, reach);
    while (collision_near_next(&near)) {
        let k = near.shape;
        let o = collider_set_owner(k);
        if (!collider_owner_moves(o)) { continue; }
        let hit = collider_set_contact(k, p).hit;
        if (hit.dist < best) { best = hit.dist; out = ColliderBodyHit(o, hit.normal); }
    }
    // Dentro do corpo (a partícula presa, que anda com ele), a pressão não é a do fluido sobre a superfície.
    if (best < 0.0) { out.owner = COLLIDER_NO_OWNER; }
    return out;
}

// Colisão contínua de uma partícula que andou de `start` (centro fora dos colliders) até `end` no passo: se o centro
// entra num sólido em algum ponto do trajeto (no fim ou no meio — a partícula rápida atravessa um sólido fino, ou a
// quina dele, e sai do outro lado; e a partícula encostada num canto, que o empurrão comum pode jogar pela face de
// fora), acha o primeiro ponto em que o centro chega à superfície (amostras em oitavos do trajeto, depois bissecção de
// 12 iterações) e segue dele com o resto do deslocamento sem a parte que entra no sólido (normal pela diferença central
// da distância); o empurrão comum completa até o raio `radius`. A partícula com o centro sempre fora passa direto, sem
// perder o deslize.
fn collider_set_sweep(start: vec3f, end: vec3f, radius: f32) -> vec3f {
    // Um passo menor que o raio não atravessa nada que o empurrão comum não resolva: a busca só para os rápidos.
    // Só o sinal da distância e, junto do toque, a diferença dela: bastam os colliders a até o raio de cada ponto.
    if (dot(end - start, end - start) <= radius * radius || collider_set_distance_within(start, radius) < 0.0) {
        return end;
    }
    // O primeiro oitavo do trajeto com o centro dentro de um sólido.
    var hi = 2.0;
    for (var k = 1u; k <= 8u; k++) {
        let t = f32(k) / 8.0;
        if (collider_set_distance_within(mix(start, end, t), radius) < 0.0) {
            hi = t;
            break;
        }
    }
    if (hi > 1.0) { return end; }
    var lo = 0.0;
    for (var k = 0u; k < 12u; k++) {
        let mid = 0.5 * (lo + hi);
        if (collider_set_distance_within(mix(start, end, mid), radius) >= 0.0) { lo = mid; } else { hi = mid; }
    }
    let touch = mix(start, end, lo);
    let e = 0.25 * radius;
    let n = normalize(vec3f(
        collider_set_distance_within(touch + vec3f(e, 0.0, 0.0), radius)
            - collider_set_distance_within(touch - vec3f(e, 0.0, 0.0), radius),
        collider_set_distance_within(touch + vec3f(0.0, e, 0.0), radius)
            - collider_set_distance_within(touch - vec3f(0.0, e, 0.0), radius),
        collider_set_distance_within(touch + vec3f(0.0, 0.0, e), radius)
            - collider_set_distance_within(touch - vec3f(0.0, 0.0, e), radius),
    ) + vec3f(0.0, 1e-20, 0.0));
    let rest = end - touch;
    return touch + rest - min(dot(rest, n), 0.0) * n;
}
