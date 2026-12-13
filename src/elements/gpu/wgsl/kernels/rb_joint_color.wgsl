// A ordem por cores das juntas (spec 046, R11): as juntas são coloridas de modo que duas da mesma cor nunca tocam o
// mesmo corpo que se move, e o solve roda cor a cor, uma invocação por junta (Gauss-Seidel por cores). A coloração, na
// GPU, por rodadas com orçamento, como a dos pares em contato (`rb_color.wgsl`): cada junta sem cor disputa os corpos
// dela (a de maior chave fica com o corpo — a chave é o índice permutado, única por junta), e a que ganhou os dois toma
// a menor cor livre nos dois. A junta que não acha cor fica na cor de sobra, resolvida em sequência numa invocação.
// A ligação das juntas só muda por evento (o pool delas): a coloração é refeita quando ele muda, não a cada passo.
//
// O estado das cores (`rb_joint_state`): as contagens em `[c]`, os cursores em `[RB_COLOR_SLOTS + c]`, os começos em
// `[2 · RB_COLOR_SLOTS + c]` — o formato de `rb_color_state`.
// Requer: `rb_color_layout`, `pool_live`, `rb_params`, `bodies` (leitura), `rb_joints_pool`, `rb_joint_live`,
// `rb_body_colors`, `rb_body_claim`, `rb_joint_color`, `rb_joint_state`, `rb_joint_order`, `rb_joint_args`.

// Juntas percorridas, no máximo (o orçamento do solve das juntas).
const RB_JOINT_COLOR_BUDGET: u32 = 16384u;

fn rb_jc_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

fn rb_jc_count() -> u32 {
    return min(arrayLength(&rb_joints_pool), RB_JOINT_COLOR_BUDGET);
}

// O corpo é um vértice do grafo (um corpo que se move)?
fn rb_jc_vertex(b: u32) -> bool {
    return b < rb_params.body_count && bodies[b].pos.w > 0.0;
}

// A junta `k` está viva e liga dois corpos, um ao menos que se move?
fn rb_jc_alive(k: u32) -> bool {
    if (k >= rb_jc_count() || !pool_live(rb_joint_live[k >> 5u], k)) { return false; }
    let a = rb_joints_pool[k].bodyA;
    let b = rb_joints_pool[k].bodyB;
    return a != b && a < rb_params.body_count && b < rb_params.body_count && (rb_jc_vertex(a) || rb_jc_vertex(b));
}

// A chave da junta na disputa: o índice permutado (o multiplicador ímpar é uma bijeção dos 32 bits), única.
fn rb_jc_key(k: u32) -> u32 {
    return (k + 1u) * 0x9E3779B1u;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_joint_color_begin_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = rb_jc_index(gid3, nwg);
    if (k >= arrayLength(&rb_joint_color)) { return; }
    rb_joint_color[k] = RB_COLOR_NONE;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_joint_color_claim_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = rb_jc_index(gid3, nwg);
    if (!rb_jc_alive(k) || rb_joint_color[k] != RB_COLOR_NONE) { return; }
    let key = rb_jc_key(k);
    let a = rb_joints_pool[k].bodyA;
    let b = rb_joints_pool[k].bodyB;
    if (rb_jc_vertex(a)) { atomicMax(&rb_body_claim[a], key); }
    if (rb_jc_vertex(b)) { atomicMax(&rb_body_claim[b], key); }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_joint_color_resolve_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = rb_jc_index(gid3, nwg);
    if (!rb_jc_alive(k) || rb_joint_color[k] != RB_COLOR_NONE) { return; }
    let key = rb_jc_key(k);
    let a = rb_joints_pool[k].bodyA;
    let b = rb_joints_pool[k].bodyB;
    let va = rb_jc_vertex(a);
    let vb = rb_jc_vertex(b);
    if (va && atomicLoad(&rb_body_claim[a]) != key) { return; }
    if (vb && atomicLoad(&rb_body_claim[b]) != key) { return; }
    var used = 0u;
    if (va) { used |= atomicLoad(&rb_body_colors[a]); }
    if (vb) { used |= atomicLoad(&rb_body_colors[b]); }
    var color = countTrailingZeros(~used);
    if (color >= RB_COLORS) {
        color = RB_COLOR_OVERFLOW;
    } else {
        if (va) { atomicOr(&rb_body_colors[a], 1u << color); }
        if (vb) { atomicOr(&rb_body_colors[b], 1u << color); }
    }
    rb_joint_color[k] = color;
}

// A contagem das juntas de cada cor; a que as rodadas não alcançaram vai para a cor de sobra.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_joint_color_count_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = rb_jc_index(gid3, nwg);
    if (!rb_jc_alive(k)) { return; }
    var color = rb_joint_color[k];
    if (color == RB_COLOR_NONE) {
        color = RB_COLOR_OVERFLOW;
        rb_joint_color[k] = color;
    }
    atomicAdd(&rb_joint_state[color], 1u);
}

// Os intervalos das cores na lista e os argumentos do despacho indireto de cada uma (uma invocação).
@compute @workgroup_size(1)
fn rb_joint_color_ranges_main() {
    var offset = 0u;
    for (var c = 0u; c <= RB_COLORS; c++) {
        let count = atomicLoad(&rb_joint_state[c]);
        atomicStore(&rb_joint_state[2u * RB_COLOR_SLOTS + c], offset);
        offset += count;
        let groups = (count + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
        rb_joint_args[c] = vec4u(min(groups, 65535u), select(1u, (groups + 65534u) / 65535u, groups > 65535u), 1u, 0u);
    }
}

// A lista das juntas por cor: cada junta na faixa da cor dela.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_joint_color_scatter_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = rb_jc_index(gid3, nwg);
    if (!rb_jc_alive(k)) { return; }
    let color = rb_joint_color[k];
    let at = atomicLoad(&rb_joint_state[2u * RB_COLOR_SLOTS + color]) + atomicAdd(&rb_joint_state[RB_COLOR_SLOTS + color], 1u);
    rb_joint_order[at] = k;
}
