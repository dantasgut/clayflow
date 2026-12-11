// A partícula do PBF de outro bloco passa à âncora do domínio antes do passo (spec 044, R6): a CPU escreve a posição
// inteira e o empacotamento a divide em bloco e parte local; aqui ela passa à âncora (`anchor` dos parâmetros) pela
// diferença exata, e as contas do solver ficam no mesmo referencial. Perto da origem a âncora é 0 e nada muda.
// Requer: pbf_params, particles, position_block, WORKGROUP_SIZE.

@compute @workgroup_size(WORKGROUP_SIZE)
fn pbf_rebase_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= pbf_params.particle_count) { return; }
    let a = pbf_params.anchor.xyz;
    let b = particles[i].block.xyz;
    if (all(b == a)) { return; }
    particles[i].pos = vec4f(relative_point(b, particles[i].pos.xyz, a, vec3f(0.0)), particles[i].pos.w);
    particles[i].posOld = vec4f(relative_point(b, particles[i].posOld.xyz, a, vec3f(0.0)), particles[i].posOld.w);
    // O quarto componente é o registro do corpo da partícula (spec 045): fica.
    particles[i].block = vec4i(a, particles[i].block.w);
}
