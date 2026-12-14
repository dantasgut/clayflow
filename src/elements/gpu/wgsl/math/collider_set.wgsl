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
    if (back > 0.0 && collider_owner_moves(owner)) {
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

// O deslocamento do plano `dot(p, n) = offset` (no mundo) no referencial da âncora (spec 044).
fn collider_plane_offset(offset: f32, n: vec3f) -> f32 {
    return collision_plane_offset(offset, n, collider_counts.anchor.xyz);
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
    // O dinâmico e o cinemático (spec 045, T049: massa zero, com a marca no centro de massa) se movem.
    return collider_bodies[owner].pos.w > 0.0 || (u32(collider_bodies[owner].com.w) & 2u) != 0u;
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
    let owner = collision_shape_owner(k);
    if (owner == NONE) {
        return ColliderContact(collider_surface_hit(first, p), COLLIDER_NO_OWNER, surface_collider_margin(first));
    }
    // O corpo de malha (spec 046, T076): o ponto no espaço da malha pela pose do corpo no tempo de quem consulta (a
    // origem da forma: o centro de massa dela fica em `com`), e o contato reage no corpo.
    let pose = collider_pose(owner, -collider_bodies[owner].com.xyz, vec3i(0));
    let hit = collider_hit_surface_local(first, quat_rotate_vec_inv(pose.rot, p - pose.pos));
    var world = hit;
    if (hit.dist < SURFACE_FAR) { world = ColliderHit(hit.dist, quat_rotate_vec(pose.rot, hit.normal)); }
    return ColliderContact(world, owner, surface_collider_margin(first));
}

// O contato de um ponto de raio `radius` com a forma corrente da consulta `near` (contrato da fase de contato, spec
// 046): o ponto na superfície da forma, a normal dela para o ponto e a profundidade (positiva com penetração), no
// registro comum (`CollisionContact`; A é o ponto: sem forma nem corpo). Só geometria: a resposta é de quem chama.
fn collision_contact_at(near: CollisionCursor, p: vec3f, radius: f32) -> CollisionContact {
    let c = collider_set_contact(near.shape, p);
    let dist = c.hit.dist - c.margin;
    return CollisionContact(
        p - dist * c.hit.normal, radius - dist, c.hit.normal, 0u, NONE, near.shape, NONE, c.owner, 1u, 0u, 0u, 0u,
    );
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

// A forma mais perto de `p` entre as que chegam a `reach` dele: a distância com sinal (descontada a folga da forma) e a
// normal da própria forma — a consulta "formas perto do ponto" (spec 046, R14) de quem precisa das duas; 3e38 sem
// nenhuma. Uma consulta só, no lugar da distância e do gradiente dela por diferenças (seis consultas a mais).
fn collider_set_nearest(p: vec3f, reach: f32) -> ColliderHit {
    var best = ColliderHit(3.0e38, vec3f(0.0, 1.0, 0.0));
    var near = collision_near_begin(p, reach);
    while (collision_near_next(&near)) {
        let c = collider_set_contact(near.shape, p);
        let d = c.hit.dist - c.margin;
        if (d < best.dist) { best = ColliderHit(d, c.hit.normal); }
    }
    return best;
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

// ── Colisão contínua (spec 046, R9): a mesma para toda partícula ─────────────────────────────────────────────────
// Formas que a varredura guarda (as da caixa do movimento); com mais, a distância volta à consulta por ponto.
const COLLISION_TRAJECTORY_SHAPES: u32 = 16u;
// Avanços, no máximo: cada um anda ao menos 1/32 do trajeto (o limiar do toque), então o orçamento cobre o trajeto.
const COLLISION_TRAJECTORY_BUDGET: u32 = 32u;

// As formas perto do trajeto, juntadas uma vez; `overflow`: eram mais que as guardadas.
struct CollisionSweepSet {
    shapes: array<u32, COLLISION_TRAJECTORY_SHAPES>,
    count: u32,
    overflow: bool,
    reach: f32,
}

// A menor distância com sinal de `p` às formas do trajeto (descontada a margem de cada uma).
fn collision_sweep_distance(shapes_near: ptr<function, CollisionSweepSet>, p: vec3f) -> f32 {
    if ((*shapes_near).overflow) { return collider_set_distance_within(p, (*shapes_near).reach); }
    var d = 3.0e38;
    for (var k = 0u; k < (*shapes_near).count; k++) {
        let c = collider_set_contact((*shapes_near).shapes[k], p);
        d = min(d, c.hit.dist - c.margin);
    }
    return d;
}

// Colisão contínua de uma partícula que andou de `start` (centro fora dos colliders) até `end` no passo: o trajeto é
// percorrido por avanço conservador — a distância do centro à superfície mais próxima é o quanto ele anda sem tocar
// nada, então nenhum avanço passa por cima de uma parede, por fina que seja. Chegado a menos do limiar da superfície
// (um quarto de `size`, a medida da partícula, ou 1/32 do trajeto), o centro segue dali com o resto do deslocamento
// sem a parte que entra no sólido (a normal pela diferença central da distância); o empurrão comum completa até o raio.
// As formas vêm uma vez da consulta com a caixa do movimento. A partícula que anda menos que a sua medida, ou que
// começa dentro de um sólido, passa direto (o empurrão comum resolve).
fn collision_sweep(start: vec3f, end: vec3f, size: f32) -> vec3f {
    let path = end - start;
    let len = length(path);
    if (len <= size || len == 0.0) { return end; }
    var shapes_near: CollisionSweepSet;
    shapes_near.count = 0u;
    shapes_near.overflow = false;
    shapes_near.reach = len + size;
    let pad = vec3f(size);
    var near = collision_box_begin(min(start, end) - pad, max(start, end) + pad, collider_counts.anchor.xyz);
    while (collision_near_next(&near)) {
        if (shapes_near.count == COLLISION_TRAJECTORY_SHAPES) {
            shapes_near.overflow = true;
            break;
        }
        shapes_near.shapes[shapes_near.count] = near.shape;
        shapes_near.count += 1u;
    }
    if (shapes_near.count == 0u) { return end; }
    let eps = max(0.25 * size, len / f32(COLLISION_TRAJECTORY_BUDGET));
    var t = 0.0;
    var touched = false;
    for (var k = 0u; k < COLLISION_TRAJECTORY_BUDGET; k++) {
        let d = collision_sweep_distance(&shapes_near, start + path * t);
        // Começar dentro de um sólido (encostado com a distância um pouco negativa pelo arredondamento, ou alcançado
        // por ele) é o toque no começo: o caminho perde a parte que entra pela normal dali, e o empurrão comum o põe
        // para fora pela face mais próxima. Deixar o caminho inteiro faria o que vem rápido atravessar a placa fina num
        // passo, e o empurrão o pôr do outro lado.
        if (d < eps) {
            touched = true;
            break;
        }
        t += d / len;
        if (t >= 1.0) { return end; }
    }
    if (!touched) { return end; }
    let touch = start + path * t;
    let e = vec3f(eps, 0.0, 0.0);
    let n = normalize(vec3f(
        collision_sweep_distance(&shapes_near, touch + e.xyy) - collision_sweep_distance(&shapes_near, touch - e.xyy),
        collision_sweep_distance(&shapes_near, touch + e.yxy) - collision_sweep_distance(&shapes_near, touch - e.yxy),
        collision_sweep_distance(&shapes_near, touch + e.yyx) - collision_sweep_distance(&shapes_near, touch - e.yyx),
    ) + vec3f(0.0, 1e-20, 0.0));
    let rest = end - touch;
    return touch + rest - min(dot(rest, n), 0.0) * n;
}
