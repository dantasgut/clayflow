// A mudança das partículas para a âncora do domínio (spec 044, R6; um programa só para todo solver de partículas,
// spec 045, R4): a CPU escreve a posição inteira e o empacotamento a divide em bloco e parte local; aqui a partícula de
// outro bloco passa à âncora (`rebase_params.anchor`) pela diferença exata, e as contas do solver ficam no mesmo
// referencial. Perto da origem a âncora é 0 e nada muda.
//
// O pool é lido em palavras: o esquema do corpo diz onde ficam o bloco e os campos de posição que o acompanham
// (`rebase_params`, escrito por evento pelo estágio). O quarto componente do bloco (o registro do corpo, spec 045) fica.
// Requer: rebase_params, rebase_particles (o pool do slot `bodies`), position_block, WORKGROUP_SIZE.

// Campos de posição por registro, no máximo (o tamanho de `rebase_params.at`).
const REBASE_FIELDS: u32 = 4u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_rebase_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= rebase_params.count) { return; }
    let base = i * rebase_params.stride;
    let at = base + rebase_params.block_at;
    let a = rebase_params.anchor.xyz;
    let b = vec3i(
        bitcast<i32>(rebase_particles[at]), bitcast<i32>(rebase_particles[at + 1u]),
        bitcast<i32>(rebase_particles[at + 2u]),
    );
    if (all(b == a)) { return; }
    for (var k = 0u; k < min(rebase_params.fields, REBASE_FIELDS); k++) {
        let p = base + rebase_params.at[k];
        let local = vec3f(
            bitcast<f32>(rebase_particles[p]), bitcast<f32>(rebase_particles[p + 1u]),
            bitcast<f32>(rebase_particles[p + 2u]),
        );
        let moved = relative_point(b, local, a, vec3f(0.0));
        rebase_particles[p] = bitcast<u32>(moved.x);
        rebase_particles[p + 1u] = bitcast<u32>(moved.y);
        rebase_particles[p + 2u] = bitcast<u32>(moved.z);
    }
    rebase_particles[at] = bitcast<u32>(a.x);
    rebase_particles[at + 1u] = bitcast<u32>(a.y);
    rebase_particles[at + 2u] = bitcast<u32>(a.z);
}
