// Os pares candidatos pela árvore de volumes das formas (spec 046, R4; `collision_pair.wgsl`). A árvore é a do
// construtor único do motor (`gpu/shaders/lbvh.ts`: códigos de Morton, ordenação, hierarquia, caixas de baixo para
// cima), sobre as caixas das formas no referencial das estruturas (`collision_pair_frame`), montada uma vez por passo.
// A cada subpasso, cada forma de um corpo que se move desce a árvore com a caixa dela alargada pela margem, com
// orçamento de nós e pilha fixa (o que passa conta como estouro).
// Requer: `collision_pair`, `ray_common`, `collision_tree_nodes`.

// Profundidade da pilha da descida (a hierarquia por prefixos de 24 bits mais o índice não passa de 56 níveis).
const COLLISION_TREE_STACK: u32 = 64u;
// Nós visitados por forma, no máximo.
const COLLISION_TREE_BUDGET: u32 = 4096u;

fn collision_tree_node(i: u32) -> RayNode {
    return ray_node_words(collision_tree_nodes[2u * i].word, collision_tree_nodes[2u * i + 1u].word);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_pairs_tree_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let a = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (a >= collision_head(COLLISION_HEAD_COUNT)) { return; }
    let body = collision_pair_body(a);
    if (body == NONE) { return; }
    let margin = collision_pair_margin_of(a, body);
    let frame = collision_pair_frame();
    let block = collision_shape_block(a);
    var lo = relative_point(block, collision_shape_vec(a, COLLISION_WORD_MIN) - vec3f(margin), frame, vec3f(0.0));
    var hi = relative_point(block, collision_shape_vec(a, COLLISION_WORD_MAX) + vec3f(margin), frame, vec3f(0.0));
    // As caixas da árvore passaram pela mesma mudança de referencial em f32: a descida leva a folga do arredondamento,
    // e o toque é conferido na conta exata (`collision_pair_touch`).
    let slack = vec3f(4.0e-7 * max(max(abs(lo.x), abs(lo.y)), max(max(abs(lo.z), abs(hi.x)), max(abs(hi.y), abs(hi.z)))));
    lo -= slack;
    hi += slack;
    var stack: array<u32, COLLISION_TREE_STACK>;
    stack[0] = 0u;
    var top = 1u;
    var budget = COLLISION_TREE_BUDGET;
    while (top > 0u) {
        if (budget == 0u) {
            atomicAdd(&pair_counts.overflow, 1u);
            break;
        }
        budget -= 1u;
        top -= 1u;
        let node = collision_tree_node(stack[top]);
        // A caixa vazia (mínimo > máximo: as formas sem caixa finita) nunca é tocada.
        if (any(node.lo > hi) || any(node.hi < lo)) { continue; }
        if ((node.left & RAY_LEAF) != 0u) {
            let b = node.right;
            if (collision_pair_allowed(a, body, b) && collision_pair_touch(a, margin, b)) {
                collision_pair_emit(body, b);
            }
            continue;
        }
        if (top + 2u > COLLISION_TREE_STACK) {
            atomicAdd(&pair_counts.overflow, 1u);
            break;
        }
        stack[top] = node.left;
        stack[top + 1u] = node.right;
        top += 2u;
    }
}
