// A partícula do FEM de outro bloco passa à âncora do domínio antes do passo (spec 044, R6): a CPU escreve a posição
// inteira e o empacotamento a divide em bloco e parte local; aqui ela passa à âncora (`anchor` dos parâmetros) pela
// diferença exata, e as contas do solver ficam no mesmo referencial. Perto da origem a âncora é 0 e nada muda.
// Requer: fem_params, nodes, position_block, WORKGROUP_SIZE.

@compute @workgroup_size(WORKGROUP_SIZE)
fn fem_rebase_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= fem_params.node_count) { return; }
    let a = fem_params.anchor.xyz;
    let b = nodes[i].block.xyz;
    if (all(b == a)) { return; }
    nodes[i].pos = vec4f(relative_point(b, nodes[i].pos.xyz, a, vec3f(0.0)), nodes[i].pos.w);
    nodes[i].pred = vec4f(relative_point(b, nodes[i].pred.xyz, a, vec3f(0.0)), nodes[i].pred.w);
    // O quarto componente é o registro do corpo da partícula (spec 045): fica.
    nodes[i].block = vec4i(a, nodes[i].block.w);
}
