// As arestas das juntas para a coloração (spec 046, R11; `GraphColorRounds`): uma por junta do pool, no índice dela —
// a junta viva liga os dois corpos (`NONE` no lado que não se move); a morta não conta. A chave é o índice permutado
// (única por junta).
// Requer: `NONE`, `pool_live`, `rb_params`, `bodies` (leitura), `rb_joints_pool`, `rb_joint_live`, `rb_joint_edges`.

fn rb_joint_vertex(b: u32) -> u32 {
    if (b >= rb_params.body_count || bodies[b].pos.w == 0.0) { return NONE; }
    return b;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_joint_edges_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= arrayLength(&rb_joint_edges)) { return; }
    var edge = vec4u(NONE, NONE, 0u, 0u);
    if (k < arrayLength(&rb_joints_pool) && pool_live(rb_joint_live[k >> 5u], k)) {
        let a = rb_joints_pool[k].bodyA;
        let b = rb_joints_pool[k].bodyB;
        if (a != b) { edge = vec4u(rb_joint_vertex(a), rb_joint_vertex(b), (k + 1u) * 0x9E3779B1u, 1u); }
    }
    rb_joint_edges[k] = edge;
}

// A contagem das arestas das juntas (a capacidade da lista, que a coloração lê de um buffer).
@compute @workgroup_size(1)
fn rb_joint_edge_count_main() {
    rb_joint_edge_count[0] = arrayLength(&rb_joint_edges);
}
