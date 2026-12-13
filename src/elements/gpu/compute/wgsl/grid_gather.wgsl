// Grade de pontos por tabela (spec 046, R5), etapa da lista de vizinhos: para cada posto da ordem por célula, a posição
// da partícula (lida em sequência pela busca) e a ordem para quem roda nela (`ns_order[posto]` = partícula + 1; o resto,
// zerado a cada reconstrução, é posto vazio). Um thread por posto, sem laço.

@compute @workgroup_size(WORKGROUP_SIZE)
fn grid_gather_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let slot = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    // Os postos ocupados: até o fim da última célula (a extra, das partículas fora do domínio).
    let last = ns_params.cell_count - 1u;
    if (slot >= cell_start[last] + cell_count_buf[last]) { return; }
    let i = sorted_particles[slot];
    let p = i * ns_params.particle_stride;
    sorted_positions[slot] = vec4f(particle_data[p], particle_data[p + 1u], particle_data[p + 2u], 0.0);
    ns_order[slot] = i + 1u;
}
