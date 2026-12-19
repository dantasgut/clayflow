// A força elétrica de longo alcance somada pela árvore (spec 047, T093 e T094): cada partícula desce a árvore das
// partículas — o nó cujo lado da caixa, sobre a distância ao centro dele, não passa do ângulo de abertura vale pelos
// momentos (`pair_tree_moments.wgsl`: carga, dipolo e quadrupolo); o outro é aberto, até as folhas (a partícula, exata).
// No domínio periódico a descida se repete para as imagens vizinhas da caixa (uma para cada lado, nos eixos
// periódicos). As partículas ligadas à partícula (as exclusões) são tiradas no fim, pela imagem mais próxima. A força
// e a metade da energia do par entram na soma por partícula (`pair_push`), que o passo de forças recolhe. No domínio
// periódico nos três eixos entra o termo do dipolo total da caixa (o contorno condutor). A descida
// tem orçamento de nós por partícula e por imagem; o que passa dele é contado em `pair_stats`, com os nós visitados.
// Requer: WORKGROUP_SIZE, ray_common, pair, pair_particles, pair_exclusions, PAIR_EXCLUSION_LIMIT,
// collision_tree_nodes, PI, pair_moments_read, pair_stats, pair_periodic, pair_min_image, pair_push.

const PAIR_TREE_STACK: u32 = 64u;

/** O campo (xyz) e o potencial (w), por unidade da constante de Coulomb, dos momentos do nó `i` no ponto `at`. */
fn pair_tree_moment_field(i: u32, at: vec3f) -> vec4f {
    let r = at - pair_moments_read[4u * i].xyz;
    let dipole = pair_moments_read[4u * i + 1u];
    let diag = pair_moments_read[4u * i + 2u].xyz;
    let off = pair_moments_read[4u * i + 3u].xyz;
    let d2 = dot(r, r);
    if (d2 <= 0.0) { return vec4f(0.0); }
    let d = sqrt(d2);
    let d3 = d2 * d;
    let d5 = d3 * d2;
    let pr = dot(dipole.xyz, r);
    let qr = vec3f(
        diag.x * r.x + off.x * r.y + off.y * r.z,
        off.x * r.x + diag.y * r.y + off.z * r.z,
        off.y * r.x + off.z * r.y + diag.z * r.z,
    );
    let rqr = dot(r, qr);
    let field = dipole.w * r / d3 + 3.0 * pr * r / d5 - dipole.xyz / d3 - qr / d5 + 2.5 * rqr * r / (d5 * d2);
    return vec4f(field, dipole.w / d + pr / d3 + 0.5 * rqr / d5);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn pair_tree_force_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let count = pair.grid.w;
    if (i >= count) { return; }
    let me = pair_particles[i];
    if (me.vel.w <= 0.0 || me.aux.z == 0.0) { return; }
    let theta = pair.tree.y;
    var sum = vec4f(0.0);
    var visited = 0u;
    var stack: array<u32, PAIR_TREE_STACK>;
    // As imagens da caixa: a própria e, nos eixos periódicos, uma para cada lado.
    let reach = vec3i(select(vec3u(0u), vec3u(1u), vec3<bool>(pair_periodic(0u), pair_periodic(1u), pair_periodic(2u))));
    for (var sz = -reach.z; sz <= reach.z; sz++) {
        for (var sy = -reach.y; sy <= reach.y; sy++) {
            for (var sx = -reach.x; sx <= reach.x; sx++) {
                let own = sx == 0 && sy == 0 && sz == 0;
                // A partícula vista da imagem: deslocada no sentido contrário.
                let at = me.pos.xyz - vec3f(vec3i(sx, sy, sz)) * pair.box_size.xyz;
                // O orçamento de nós é de cada descida (uma por imagem).
                var budget = pair.tree_ids.y;
                stack[0] = 0u;
                var top = 1u;
                while (top > 0u && budget > 0u) {
                    budget -= 1u;
                    visited += 1u;
                    top -= 1u;
                    let index = stack[top];
                    let size = pair_moments_read[4u * index].w;
                    if (size < 0.0) { continue; }
                    let leaf = index + 1u >= count;
                    if (leaf) {
                        let nd = ray_node_words(collision_tree_nodes[2u * index].word, collision_tree_nodes[2u * index + 1u].word);
                        if (own && nd.right == i) { continue; }
                        sum += pair_tree_moment_field(index, at);
                        continue;
                    }
                    let r = at - pair_moments_read[4u * index].xyz;
                    if (size * size > theta * theta * dot(r, r) && top + 2u <= PAIR_TREE_STACK) {
                        let nd = ray_node_words(collision_tree_nodes[2u * index].word, collision_tree_nodes[2u * index + 1u].word);
                        stack[top] = nd.left;
                        stack[top + 1u] = nd.right;
                        top += 2u;
                        continue;
                    }
                    sum += pair_tree_moment_field(index, at);
                }
                if (top > 0u) { atomicAdd(&pair_stats[PAIR_STAT_TREE_CUT], 1u); }
            }
        }
    }
    atomicAdd(&pair_stats[PAIR_STAT_TREE_VISITED], visited);
    // Periódico nos três eixos: a soma pelas imagens de uma caixa depende do dipolo total dela (e ele salta quando uma
    // partícula dá a volta). O termo do contorno condutor, (4π/3V)·M, leva-a à da rede infinita (a de Ewald) e tira o
    // salto. O dipolo é o da raiz da árvore.
    if (reach.x + reach.y + reach.z == 3) {
        let gain = 4.0 * PI / (3.0 * pair.box_size.x * pair.box_size.y * pair.box_size.z);
        let total = pair_moments_read[1].xyz;
        sum += vec4f(gain * total, -gain * dot(total, me.pos.xyz - pair_moments_read[0].xyz));
    }
    // As ligadas à partícula não interagem pelo par: tiradas pela imagem mais próxima.
    for (var n = 0u; n < min(me.excl_count, PAIR_EXCLUSION_LIMIT); n++) {
        let other = pair_particles[pair_exclusions[me.excl_first + n].other];
        let r = pair_min_image(me.pos.xyz - other.pos.xyz);
        let d2 = dot(r, r);
        if (d2 <= 0.0) { continue; }
        let d = sqrt(d2);
        sum -= vec4f(other.aux.z * r / (d2 * d), other.aux.z / d);
    }
    let scale = pair.tree.x * me.aux.z;
    // Metade da energia do par em cada lado.
    pair_push(i, scale * sum.xyz, 0.5 * scale * sum.w);
}
