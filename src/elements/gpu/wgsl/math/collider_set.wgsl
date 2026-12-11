// Conjunto de colliders (spec 005, R17): pools tipados de plano, caixa, esfera e superfície (spec 010), com a pose dos
// colliders dinâmicos vinda do corpo dono. Requerido pelos estágios que colidem partículas/nós contra o mundo (SPH, PBF,
// MPM, XPBD, FEM, partículas); o `ColliderSet` (C3) fornece as fontes dos recursos (`colliderResources`, spec 031). O
// colisor de malha é um colisor de superfície (P2: o campo de distância assado dos triângulos).
//
// Requer: structs `ColliderSetCounts`, `PlaneCollider`, `BoxCollider`, `SphereCollider`, `RigidBody`
// e `SurfaceCollider` (gerados dos schemas); `quat.wgsl`; `sdf.wgsl`; `surface_collider_hit.wgsl`.


// O referencial das contas é o da âncora do domínio das partículas (spec 044, `collider_counts.anchor`): a pose dos
// colliders e o plano chegam a ele pela diferença exata; a superfície (no mundo absoluto) recebe o ponto em f32.

// Collider sem corpo dono: o centro é a posição de mundo, sem rotação.
const COLLIDER_NO_OWNER: u32 = NONE;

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

// Plano em espaço de mundo (como na narrowphase): f(p) = dot(p, n) − offset.
fn collider_hit_plane(i: u32, p: vec3f) -> ColliderHit {
    let n = normalize(collider_planes[i].normal.xyz);
    return ColliderHit(sdf_plane(p, n, collider_plane_offset(collider_planes[i].offset, n)), n);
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

fn collider_hit_box(i: u32, p: vec3f) -> ColliderHit {
    let pose  = collider_pose(collider_owners[i], collider_boxes[i].center.xyz, collider_boxes[i].block.xyz);
    let half  = collider_boxes[i].halfExtents.xyz;
    let local = quat_rotate_vec_inv(pose.rot, p - pose.pos);
    let d     = sdf_box(local, half);
    // Fora da caixa por mais de um eixo (uma aresta, um canto, a caixa interna achatada de uma cápsula), a normal é a
    // direção do ponto mais perto da caixa; senão, a da face mais próxima. O raio de arredondamento (`halfExtents.w`,
    // P8) só desloca a distância.
    let out   = max(abs(local) - half, vec3f(0.0));
    var g     = sdf_gradient_rb(local, d, 1u, vec4f(half, 0.0));
    if (u32(out.x > 0.0) + u32(out.y > 0.0) + u32(out.z > 0.0) > 1u) { g = sign(local) * out; }
    return ColliderHit(d - collider_boxes[i].halfExtents.w, normalize(quat_rotate_vec(pose.rot, g)));
}

fn collider_hit_sphere(i: u32, p: vec3f) -> ColliderHit {
    let pose = collider_pose(collider_owners[collider_counts.sphere_owner_base + i], collider_spheres[i].center.xyz,
        collider_spheres[i].block.xyz);
    let r    = p - pose.pos;
    let len  = length(r);
    let n    = select(vec3f(0.0, 1.0, 0.0), r / len, len > 1e-8);
    return ColliderHit(sdf_sphere(r, collider_spheres[i].radius), n);
}

// Partícula de raio `radius`: se penetra, sai pela normal e a componente normal entrante da velocidade é refletida com
// a restituição dada.
fn collider_resolve_particle(
    hit: ColliderHit,
    p: ptr<function, vec3f>,
    v: ptr<function, vec3f>,
    radius: f32,
    restitution: f32,
) {
    if (hit.dist >= radius) { return; }
    *p += (radius - hit.dist) * hit.normal;
    let vn = dot(*v, hit.normal);
    if (vn < 0.0) { *v -= (1.0 + restitution) * vn * hit.normal; }
}

// Empurra a partícula para fora de todos os colliders (plano, caixa, esfera, superfície, nessa ordem; sem superfícies
// o último laço não roda e as contas são as de antes — spec 010).
fn collider_set_push_out(p: ptr<function, vec3f>, v: ptr<function, vec3f>, radius: f32, restitution: f32) {
    for (var i = 0u; i < collider_counts.plane_count; i++) {
        collider_resolve_particle(collider_hit_plane(i, *p), p, v, radius, restitution);
    }
    for (var i = 0u; i < collider_counts.box_count; i++) {
        collider_resolve_particle(collider_hit_box(i, *p), p, v, radius, restitution);
    }
    for (var i = 0u; i < collider_counts.sphere_count; i++) {
        collider_resolve_particle(collider_hit_sphere(i, *p), p, v, radius, restitution);
    }
    for (var i = 0u; i < collider_counts.surface_count; i++) {
        collider_resolve_particle(collider_surface_hit(surface_collider_first(i), *p), p, v, radius + surface_collider_margin(surface_collider_first(i)), restitution);
    }
}

// ── A reação nos corpos donos (P7) ────────────────────────────────────────────────────────────────────────────────
// Quem é empurrado por um collider de corpo rígido devolve o impulso ao corpo: a soma por corpo, em ponto fixo, no pool
// `RigidReaction` (`collider_reaction`, 12 palavras por corpo: 0..2 o impulso linear, 4..6 o angular em torno do centro
// do corpo, 8..10 a massa das partículas que o tocaram no quadro, por eixo), que o `RigidReactionFlow` aplica à
// velocidade e zera no fim da física do quadro. O impulso é o que a partícula perdeu para o sólido: a massa vezes a
// velocidade de aproximação no empurrão para fora, e o da pressão da fronteira sólida dos fluidos. O acoplamento é
// explícito (o corpo responde no quadro seguinte), estável enquanto a massa que o toca de um lado é menor que a dele:
// acima disso o estágio reduz a soma, eixo a eixo.

// Palavras por N·s (e por N·m·s, por kg) das somas: resolução de 1,5e-5, até ±16 000 por corpo e por quadro.
const COLLIDER_REACTION_SCALE: f32 = 65536.0;
// Palavras por corpo.
const COLLIDER_REACTION_STRIDE: u32 = 12u;

fn collider_reaction_word(x: f32) -> i32 {
    return i32(round(clamp(x * COLLIDER_REACTION_SCALE, -1.0e9, 1.0e9)));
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

// O corpo `owner` deu o impulso `j` (N·s) em quem está em `p`: recebe o oposto, no mesmo ponto. `touching` é a massa
// de quem foi empurrado, por eixo (a massa vezes o quadrado da normal do contato), vezes a fração do quadro que esta
// passada representa (1 / passadas do solver no quadro); zero numa força que não é contato.
fn collider_react(owner: u32, p: vec3f, j: vec3f, touching: vec3f) {
    if (!collider_owner_moves(owner)) { return; }
    let t = cross(p - collider_owner_center(owner), -j);
    let b = owner * COLLIDER_REACTION_STRIDE;
    atomicAdd(&collider_reaction[b], collider_reaction_word(-j.x));
    atomicAdd(&collider_reaction[b + 1u], collider_reaction_word(-j.y));
    atomicAdd(&collider_reaction[b + 2u], collider_reaction_word(-j.z));
    atomicAdd(&collider_reaction[b + 4u], collider_reaction_word(t.x));
    atomicAdd(&collider_reaction[b + 5u], collider_reaction_word(t.y));
    atomicAdd(&collider_reaction[b + 6u], collider_reaction_word(t.z));
    if (any(touching != vec3f(0.0))) {
        atomicAdd(&collider_reaction[b + 8u], collider_reaction_word(touching.x));
        atomicAdd(&collider_reaction[b + 9u], collider_reaction_word(touching.y));
        atomicAdd(&collider_reaction[b + 10u], collider_reaction_word(touching.z));
    }
}

// Como `collider_resolve_particle`, contra um collider que pode ter dono: a velocidade refletida é a relativa à do
// corpo no ponto, e o corpo recebe o impulso que a partícula perde — a massa vezes a velocidade com que ela se
// aproximava do corpo. `v_react` é a velocidade com que a partícula chega (a do solver por velocidade; a das posições
// do substep, no solver por posição). Num solver em que a colisão roda `passes` vezes por substep (as iterações do
// PBF), cada passada leva 1/`passes` da aproximação, e não mais do que ela mesma empurrou para fora (`inv_dt` > 0:
// Δx·inv_dt) — a partícula presa dentro do corpo, que anda com ele, não dá impulso por mais fundo que esteja.
// `share`: a fração do quadro desta passada (1 / passadas do solver no quadro), para a massa que toca o corpo.
fn collider_resolve_coupled(
    hit: ColliderHit,
    owner: u32,
    p: ptr<function, vec3f>,
    v: ptr<function, vec3f>,
    radius: f32,
    restitution: f32,
    v_react: vec3f,
    passes: f32,
    inv_dt: f32,
    mass: f32,
    share: f32,
) {
    if (hit.dist >= radius) { return; }
    let push = radius - hit.dist;
    *p += push * hit.normal;
    let vb = collider_owner_velocity(owner, *p);
    let vn = dot(*v - vb, hit.normal);
    if (vn < 0.0) { *v -= (1.0 + restitution) * vn * hit.normal; }
    var approach = max(-dot(v_react - vb, hit.normal), 0.0) / passes;
    if (inv_dt > 0.0) { approach = min(approach, push * inv_dt); }
    if (approach > 0.0) {
        collider_react(owner, *p, mass * approach * hit.normal, mass * share * hit.normal * hit.normal);
    }
}

// `collider_set_push_out` com a reação nos corpos donos (P7): a mesma ordem e, contra os estáticos, as mesmas contas.
fn collider_set_push_out_coupled(
    p: ptr<function, vec3f>,
    v: ptr<function, vec3f>,
    radius: f32,
    restitution: f32,
    v_react: vec3f,
    passes: f32,
    inv_dt: f32,
    mass: f32,
    share: f32,
) {
    for (var i = 0u; i < collider_counts.plane_count; i++) {
        collider_resolve_particle(collider_hit_plane(i, *p), p, v, radius, restitution);
    }
    for (var i = 0u; i < collider_counts.box_count; i++) {
        collider_resolve_coupled(collider_hit_box(i, *p), collider_owners[i], p, v, radius, restitution, v_react, passes,
            inv_dt, mass, share);
    }
    for (var i = 0u; i < collider_counts.sphere_count; i++) {
        collider_resolve_coupled(collider_hit_sphere(i, *p), collider_owners[collider_counts.sphere_owner_base + i],
            p, v, radius, restitution, v_react, passes, inv_dt, mass, share);
    }
    for (var i = 0u; i < collider_counts.surface_count; i++) {
        collider_resolve_particle(collider_surface_hit(surface_collider_first(i), *p), p, v, radius + surface_collider_margin(surface_collider_first(i)), restitution);
    }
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
    for (var i = 0u; i < collider_counts.box_count; i++) {
        let o = collider_owners[i];
        if (!collider_owner_moves(o)) { continue; }
        let hit = collider_hit_box(i, p);
        if (hit.dist < best) { best = hit.dist; out = ColliderBodyHit(o, hit.normal); }
    }
    for (var i = 0u; i < collider_counts.sphere_count; i++) {
        let o = collider_owners[collider_counts.sphere_owner_base + i];
        if (!collider_owner_moves(o)) { continue; }
        let hit = collider_hit_sphere(i, p);
        if (hit.dist < best) { best = hit.dist; out = ColliderBodyHit(o, hit.normal); }
    }
    // Dentro do corpo (a partícula presa, que anda com ele), a pressão não é a do fluido sobre a superfície.
    if (best < 0.0) { out.owner = COLLIDER_NO_OWNER; }
    return out;
}

// A pressão da fronteira sólida dos fluidos deu o impulso `j` (N·s) na partícula em `p`, que está a menos de `reach`
// de um corpo: o corpo recebe o oposto da parte de `j` que empurra a partícula para fora dele. O termo da fronteira
// soma todos os sólidos em volta (o chão, as paredes): a parte ao longo da normal do corpo é a dele. É uma força de
// pressão, não um contato: não entra na massa que toca o corpo.
fn collider_react_pressure(p: vec3f, reach: f32, j: vec3f) {
    if (all(j == vec3f(0.0))) { return; }
    let body = collider_set_nearest_body(p, reach);
    if (body.owner == COLLIDER_NO_OWNER) { return; }
    let out = dot(j, body.normal);
    if (out > 0.0) { collider_react(body.owner, p, out * body.normal, vec3f(0.0)); }
}

// Menor distância com sinal de `p` aos colliders (plano, caixa, esfera, superfície); 3e38 sem nenhum.
fn collider_set_distance(p: vec3f) -> f32 {
    var d = 3.0e38;
    for (var i = 0u; i < collider_counts.plane_count; i++) { d = min(d, collider_hit_plane(i, p).dist); }
    for (var i = 0u; i < collider_counts.box_count; i++) { d = min(d, collider_hit_box(i, p).dist); }
    for (var i = 0u; i < collider_counts.sphere_count; i++) { d = min(d, collider_hit_sphere(i, p).dist); }
    for (var i = 0u; i < collider_counts.surface_count; i++) {
        let first = surface_collider_first(i);
        d = min(d, collider_surface_hit(first, p).dist - surface_collider_margin(first));
    }
    return d;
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
    if (dot(end - start, end - start) <= radius * radius || collider_set_distance(start) < 0.0) { return end; }
    // O primeiro oitavo do trajeto com o centro dentro de um sólido.
    var hi = 2.0;
    for (var k = 1u; k <= 8u; k++) {
        let t = f32(k) / 8.0;
        if (collider_set_distance(mix(start, end, t)) < 0.0) {
            hi = t;
            break;
        }
    }
    if (hi > 1.0) { return end; }
    var lo = 0.0;
    for (var k = 0u; k < 12u; k++) {
        let mid = 0.5 * (lo + hi);
        if (collider_set_distance(mix(start, end, mid)) >= 0.0) { lo = mid; } else { hi = mid; }
    }
    let touch = mix(start, end, lo);
    let e = 0.25 * radius;
    let n = normalize(vec3f(
        collider_set_distance(touch + vec3f(e, 0.0, 0.0)) - collider_set_distance(touch - vec3f(e, 0.0, 0.0)),
        collider_set_distance(touch + vec3f(0.0, e, 0.0)) - collider_set_distance(touch - vec3f(0.0, e, 0.0)),
        collider_set_distance(touch + vec3f(0.0, 0.0, e)) - collider_set_distance(touch - vec3f(0.0, 0.0, e)),
    ) + vec3f(0.0, 1e-20, 0.0));
    let rest = end - touch;
    return touch + rest - min(dot(rest, n), 0.0) * n;
}

// Nó de grade a menos de `band` da superfície (ou dentro): remove a componente normal entrante da velocidade
// (deslizamento livre). A faixa de uma célula mantém as partículas fora do collider sem mover posições (o volume
// das partículas fica coerente com o J).
fn collider_constrain_node(hit: ColliderHit, v: ptr<function, vec3f>, band: f32) {
    if (hit.dist >= band) { return; }
    let vn = dot(*v, hit.normal);
    if (vn < 0.0) { *v -= vn * hit.normal; }
}

fn collider_set_constrain(p: vec3f, v: ptr<function, vec3f>, band: f32) {
    for (var i = 0u; i < collider_counts.plane_count; i++) {
        collider_constrain_node(collider_hit_plane(i, p), v, band);
    }
    for (var i = 0u; i < collider_counts.box_count; i++) {
        collider_constrain_node(collider_hit_box(i, p), v, band);
    }
    for (var i = 0u; i < collider_counts.sphere_count; i++) {
        collider_constrain_node(collider_hit_sphere(i, p), v, band);
    }
    for (var i = 0u; i < collider_counts.surface_count; i++) {
        collider_constrain_node(collider_surface_hit(surface_collider_first(i), p), v, band);
    }
}

// `collider_set_constrain` com a reação nos corpos donos (P7): o nó de massa `mass` perde a velocidade normal relativa
// à do corpo no ponto, e o corpo recebe o impulso oposto inteiro — na grade a restrição é a força de pressão do
// material sobre o sólido, somada a cada substep.
fn collider_constrain_coupled(
    hit: ColliderHit,
    owner: u32,
    p: vec3f,
    v: ptr<function, vec3f>,
    band: f32,
    mass: f32,
    share: f32,
) {
    // O corpo que se move tem metade da faixa: com a faixa inteira o material o sustenta a uma célula de distância (o
    // corpo boia sem tocar a superfície); a parede fina, que é o que a faixa inteira protege, é do sólido fixo.
    if (hit.dist >= select(band, 0.5 * band, collider_owner_moves(owner))) { return; }
    let vn = dot(*v - collider_owner_velocity(owner, p), hit.normal);
    if (vn < 0.0) {
        *v -= vn * hit.normal;
        collider_react(owner, p, -mass * vn * hit.normal, mass * share * hit.normal * hit.normal);
    }
}

fn collider_set_constrain_coupled(p: vec3f, v: ptr<function, vec3f>, band: f32, mass: f32, share: f32) {
    for (var i = 0u; i < collider_counts.plane_count; i++) {
        collider_constrain_node(collider_hit_plane(i, p), v, band);
    }
    for (var i = 0u; i < collider_counts.box_count; i++) {
        collider_constrain_coupled(collider_hit_box(i, p), collider_owners[i], p, v, band, mass, share);
    }
    for (var i = 0u; i < collider_counts.sphere_count; i++) {
        collider_constrain_coupled(collider_hit_sphere(i, p), collider_owners[collider_counts.sphere_owner_base + i],
            p, v, band, mass, share);
    }
    for (var i = 0u; i < collider_counts.surface_count; i++) {
        collider_constrain_node(collider_surface_hit(surface_collider_first(i), p), v, band);
    }
}

// ── Adesão de fluidos às fronteiras (spec 030) ──────────────────────────────────────────────────────────────────────
// A fronteira é genérica: distância com sinal e normal (`ColliderHit`) — os planos do domínio e os colliders do conjunto
// hoje; os colisores de fluido da 015/016 entram pelo mesmo `ColliderHit`.

// Adesão de uma fronteira a menos de H: a velocidade ganha `dt · accel · I(δ)` na direção da superfície (I = integral de
// meio-espaço do núcleo de Akinci, δ = d/H; dentro do sólido, δ = 0) e a componente tangencial é amortecida
// implicitamente por `1 / (1 + dt · tangential · I(δ))` (aderência ao escorrer, sem instabilidade).
fn collider_adhesion_contact(
    hit: ColliderHit,
    v: ptr<function, vec3f>,
    H: f32,
    accel: f32,
    tangential: f32,
    dt: f32,
) {
    if (hit.dist >= H) { return; }
    let weight = akinci_adhesion_half_space(max(hit.dist, 0.0) / H);
    if (weight <= 0.0) { return; }
    let n = hit.normal;
    var vel = *v - dt * accel * weight * n;
    let vn = dot(vel, n);
    let vt = (vel - vn * n) / (1.0 + dt * tangential * weight);
    *v = vn * n + vt;
}

// Adesão somada sobre os planos do domínio (piso e lados mínimos, como a colisão) e os colliders plano/caixa/esfera/
// superfície.
fn collider_set_adhesion(
    p: vec3f,
    v: ptr<function, vec3f>,
    H: f32,
    accel: f32,
    tangential: f32,
    dt: f32,
    bound_min: vec3f,
) {
    collider_adhesion_contact(ColliderHit(p.y - bound_min.y, vec3f(0.0, 1.0, 0.0)), v, H, accel, tangential, dt);
    collider_adhesion_contact(ColliderHit(p.x - bound_min.x, vec3f(1.0, 0.0, 0.0)), v, H, accel, tangential, dt);
    collider_adhesion_contact(ColliderHit(p.z - bound_min.z, vec3f(0.0, 0.0, 1.0)), v, H, accel, tangential, dt);
    for (var i = 0u; i < collider_counts.plane_count; i++) {
        collider_adhesion_contact(collider_hit_plane(i, p), v, H, accel, tangential, dt);
    }
    for (var i = 0u; i < collider_counts.box_count; i++) {
        collider_adhesion_contact(collider_hit_box(i, p), v, H, accel, tangential, dt);
    }
    for (var i = 0u; i < collider_counts.sphere_count; i++) {
        collider_adhesion_contact(collider_hit_sphere(i, p), v, H, accel, tangential, dt);
    }
    for (var i = 0u; i < collider_counts.surface_count; i++) {
        collider_adhesion_contact(collider_surface_hit(surface_collider_first(i), p), v, H, accel, tangential, dt);
    }
}

