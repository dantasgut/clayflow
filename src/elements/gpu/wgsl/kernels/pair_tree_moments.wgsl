// Os momentos de cada nó da árvore das partículas de pares (spec 047, T093): a carga total, o dipolo e o quadrupolo
// sem traço (Σ q·(3·dᵢ·dⱼ − d²·δᵢⱼ)) do grupo de cargas do nó, em torno do centro da caixa dele — quatro `vec4f` por nó
// em `pair_moments`: (centro, o maior lado da caixa), (dipolo, carga), (xx, yy, zz, 0) e (xy, xz, yz, 0). O nó vazio
// (só partículas fora do passo) tem o lado negativo.
// Três despachos, depois das caixas da árvore: os contadores zerados (`pair_moments_clear_main`); os momentos das
// folhas (`pair_moments_leaves_main`: a carga na posição da partícula); e a subida (`pair_moments_climb_main`), no
// molde da subida das caixas (`ray_refit.wgsl`) — em cada nó interno a segunda invocação a chegar junta os momentos
// dos dois filhos, levados ao centro do nó, e continua. Os dos nós internos passam por um temporário atômico (só as
// operações atômicas garantem que uma invocação de outro grupo veja a escrita); os das folhas já estão visíveis.
// Requer: WORKGROUP_SIZE, ray_common, build, collision_tree_nodes, ray_parents, pair_particles, pair_moments,
// pair_moment_tmp, pair_moment_counters.

/** Os níveis da subida no máximo (o orçamento do laço: a altura da árvore). */
const PAIR_MOMENT_CLIMB: u32 = 128u;

struct PairMoment {
    center: vec3f,
    size: f32,
    dipole: vec3f,
    charge: f32,
    diag: vec3f,
    off: vec3f,
}

fn pair_moment_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

fn pair_moment_node(i: u32) -> RayNode {
    return ray_node_words(collision_tree_nodes[2u * i].word, collision_tree_nodes[2u * i + 1u].word);
}

fn pair_moment_tmp_vec(w: u32) -> vec4f {
    return vec4f(
        bitcast<f32>(atomicLoad(&pair_moment_tmp[w])),
        bitcast<f32>(atomicLoad(&pair_moment_tmp[w + 1u])),
        bitcast<f32>(atomicLoad(&pair_moment_tmp[w + 2u])),
        bitcast<f32>(atomicLoad(&pair_moment_tmp[w + 3u])),
    );
}

fn pair_moment_tmp_set(w: u32, v: vec4f) {
    atomicStore(&pair_moment_tmp[w], bitcast<u32>(v.x));
    atomicStore(&pair_moment_tmp[w + 1u], bitcast<u32>(v.y));
    atomicStore(&pair_moment_tmp[w + 2u], bitcast<u32>(v.z));
    atomicStore(&pair_moment_tmp[w + 3u], bitcast<u32>(v.w));
}

/** Os momentos de um filho: os da folha (escritos no despacho anterior) ou os do nó interno (atômicos, deste). */
fn pair_moment_load(i: u32) -> PairMoment {
    var a: vec4f;
    var b: vec4f;
    var c: vec4f;
    var d: vec4f;
    if (i + 1u >= build.leaves) {
        a = pair_moments[4u * i];
        b = pair_moments[4u * i + 1u];
        c = pair_moments[4u * i + 2u];
        d = pair_moments[4u * i + 3u];
    } else {
        a = pair_moment_tmp_vec(16u * i);
        b = pair_moment_tmp_vec(16u * i + 4u);
        c = pair_moment_tmp_vec(16u * i + 8u);
        d = pair_moment_tmp_vec(16u * i + 12u);
    }
    return PairMoment(a.xyz, a.w, b.xyz, b.w, c.xyz, d.xyz);
}

/** Grava os momentos de um nó interno: no temporário atômico (para o irmão) e no nó (para a soma das forças). */
fn pair_moment_store(i: u32, m: PairMoment) {
    pair_moment_tmp_set(16u * i, vec4f(m.center, m.size));
    pair_moment_tmp_set(16u * i + 4u, vec4f(m.dipole, m.charge));
    pair_moment_tmp_set(16u * i + 8u, vec4f(m.diag, 0.0));
    pair_moment_tmp_set(16u * i + 12u, vec4f(m.off, 0.0));
    pair_moments[4u * i] = vec4f(m.center, m.size);
    pair_moments[4u * i + 1u] = vec4f(m.dipole, m.charge);
    pair_moments[4u * i + 2u] = vec4f(m.diag, 0.0);
    pair_moments[4u * i + 3u] = vec4f(m.off, 0.0);
}

/** Os momentos `m` levados ao centro `to` (somados em `into`); o grupo vazio não soma. */
fn pair_moment_add(into: PairMoment, m: PairMoment) -> PairMoment {
    if (m.size < 0.0) { return into; }
    var out = into;
    let d = m.center - into.center;
    let pd = dot(d, m.dipole);
    out.charge += m.charge;
    out.dipole += m.dipole + m.charge * d;
    out.diag += m.diag + 6.0 * d * m.dipole - vec3f(2.0 * pd) + m.charge * (3.0 * d * d - vec3f(dot(d, d)));
    out.off += m.off
        + 3.0 * vec3f(
            d.x * m.dipole.y + m.dipole.x * d.y,
            d.x * m.dipole.z + m.dipole.x * d.z,
            d.y * m.dipole.z + m.dipole.y * d.z,
        )
        + 3.0 * m.charge * vec3f(d.x * d.y, d.x * d.z, d.y * d.z);
    return out;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_moments_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = pair_moment_index(gid3, nwg);
    if (i + 1u >= build.leaves) { return; }
    atomicStore(&pair_moment_counters[i], 0u);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_moments_leaves_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = pair_moment_index(gid3, nwg);
    if (j >= build.leaves) { return; }
    let leaf = build.leaves - 1u + j;
    let p = pair_particles[pair_moment_node(leaf).right];
    let present = p.vel.w > 0.0;
    pair_moments[4u * leaf] = vec4f(p.pos.xyz, select(-1.0, 0.0, present));
    pair_moments[4u * leaf + 1u] = vec4f(vec3f(0.0), select(0.0, p.aux.z, present));
    pair_moments[4u * leaf + 2u] = vec4f(0.0);
    pair_moments[4u * leaf + 3u] = vec4f(0.0);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_moments_climb_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = pair_moment_index(gid3, nwg);
    if (j >= build.leaves || build.leaves == 1u) { return; }
    var node = ray_parents[build.nodeBase + build.leaves - 1u + j];
    for (var level = 0u; level < PAIR_MOMENT_CLIMB; level++) {
        if (atomicAdd(&pair_moment_counters[node], 1u) == 0u) { return; }
        let nd = pair_moment_node(node);
        let empty = nd.lo.x > nd.hi.x;
        let side = nd.hi - nd.lo;
        var m = PairMoment(
            select(0.5 * (nd.lo + nd.hi), vec3f(0.0), empty),
            select(max(side.x, max(side.y, side.z)), -1.0, empty),
            vec3f(0.0), 0.0, vec3f(0.0), vec3f(0.0),
        );
        m = pair_moment_add(m, pair_moment_load(nd.left));
        m = pair_moment_add(m, pair_moment_load(nd.right));
        pair_moment_store(node, m);
        if (node == 0u) { return; }
        node = ray_parents[build.nodeBase + node];
    }
}
