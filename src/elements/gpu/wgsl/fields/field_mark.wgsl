// Marcação dos blocos do campo (spec 033, R11): a tabela é limpa a cada quadro (`field_clear_main`); depois, por
// partícula, os blocos que o suporte do núcleo dela cobre (até 2 × 2 × 2: o suporte de 2 espaçamentos cabe num bloco de
// 4) entram na tabela pela inserção comum das tabelas de blocos (`brick_insert`, na instância `_field`: a troca atômica
// da chave e o índice pelo alocador de páginas comum; o contador é o registro 0 de `field_counts`), com o corpo na
// palavra do dono. Cada partícula também amplia os limites
// do campo (em voxels, o suporte do núcleo: a caixa justa da água, reduzida no grupo antes dos atômicos globais) — a
// caixa da marcha e o enquadramento da vista da luz. Blocos, contagem e limites nunca voltam à CPU. A limpeza também
// fixa o nível da superfície do quadro: o do anterior (o canal temporal `field_state`, T060f) corrigido pelo volume que
// ele deu contra o das partículas (N ·
// espaçamento³) — o campo conserva o volume em movimento, onde a superfície agitada perderia espessura. Só nos quadros
// em que a simulação avança: parada, o nível fica (a imagem não depende de quantos quadros foram desenhados).
// Requer: WORKGROUP_SIZE, NONE, fluid_field, field_common, a inserção `_field`, field_sorted (leitura, na ordem da grade),
// field_kernel (leitura), field_data_atomic, field_counts_write, field_state, field_state_previous.

@compute @workgroup_size(WORKGROUP_SIZE)
fn field_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i == 0u) {
        atomicStore(&field_counts[0], 0u);
        for (var k = 0u; k < 3u; k++) {
            atomicStore(&field_data_atomic[k], brick_ordered(2147483647));
            atomicStore(&field_data_atomic[k + 3u], brick_ordered(-2147483647));
        }
        // O nível e o volume do quadro anterior: a fatia anterior do canal temporal (`field_state_previous`).
        let previous = bitcast<f32>(field_state_previous[0]);
        let volume = f32(field_state_previous[1]) / FIELD_VOLUME_ONE;
        // O volume a conservar é o das partículas vivas (as do quadro anterior, contadas na marcação): a reserva
        // retirada de um corpo não é água (spec 050: com ela na conta, o nível descia ao mínimo e a superfície da
        // região de partículas inchava).
        let counted = field_state_previous[2];
        let living = select(fluid_field.sizes.x, counted, counted > 0u);
        let wanted = f32(living) * pow(fluid_field.grid.x / fluid_field.grid.y, 3.0);
        var iso = fluid_field.tuning.w;
        if (field_state_previous[3] > 0u) {
            // Com a água de fora em volta da região das partículas (spec 050, T076; os voxels dela, contados por
            // `field_bath_fill_main`), o volume do campo não é só o das partículas — a faixa e o que fica abaixo do
            // chão entram na soma, com a borda dos blocos de fora contada pela metade —, e o acerto do nível por ele
            // levava o nível ao mínimo (a superfície das partículas inchava em caroços sobre a do lago): fica o nível
            // de base.
            iso = fluid_field.tuning.w;
        } else if (previous > 0.0 && time.steps == 0u) {
            iso = previous;
        } else if (previous > 0.0 && volume > 0.0 && wanted > 0.0) {
            iso = clamp(previous * pow(volume / wanted, FIELD_ISO_GAIN), FIELD_ISO_MIN, FIELD_ISO_MAX);
        }
        // O nível do quadro: no estado (o seguinte o lê) e no cabeçalho das consultas; o volume do quadro recomeça.
        atomicStore(&field_state[0], bitcast<u32>(iso));
        atomicStore(&field_state[1], 0u);
        atomicStore(&field_state[2], 0u);
        atomicStore(&field_state[3], 0u);
        atomicStore(&field_data_atomic[FIELD_ISO_WORD], bitcast<u32>(iso));
    }
    if (i > fluid_field.sizes.z) { return; }
    atomicStore(&field_data_atomic[brick_key_word_field(i)], BRICK_EMPTY);
    atomicStore(&field_data_atomic[brick_key_word_field(i) + 1u], NONE);
    if (i <= brick_super_mask_field()) { atomicStore(&field_data_atomic[brick_super_word_field(i)], BRICK_EMPTY); }
}

var<workgroup> field_wg_bounds: array<atomic<i32>, 6>;

@compute @workgroup_size(BRICK_INSERT_GROUP_field)
fn field_mark_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    if (lid < 3u) {
        atomicStore(&field_wg_bounds[lid], 2147483647);
        atomicStore(&field_wg_bounds[lid + 3u], -2147483647);
    }
    brick_insert_begin_field(lid);
    workgroupBarrier();
    let t = gid3.x + gid3.y * nwg.x * BRICK_INSERT_GROUP_field;
    var live = t < fluid_field.sizes.x;
    let i = t;
    if (live) { live = field_sorted[t].w >= 0.0; }
    if (live) {
        atomicAdd(&field_state[2], 1u);
        let center = field_kernel[i * 3u].xyz;
        let reach = field_kernel[i * 3u + 2u].z;
        let lo = field_brick_of(center - vec3f(reach));
        let hi = field_brick_of(center + vec3f(reach));
        let m = u32(field_sorted[i].w);
        for (var z = lo.z; z <= hi.z; z++) {
            for (var y = lo.y; y <= hi.y; y++) {
                for (var x = lo.x; x <= hi.x; x++) { brick_insert_once_field(vec3i(x, y, z), m); }
            }
        }
        let vlo = vec3i(floor((center - vec3f(reach)) / field_voxel()));
        let vhi = vec3i(ceil((center + vec3f(reach)) / field_voxel()));
        for (var a = 0u; a < 3u; a++) {
            atomicMin(&field_wg_bounds[a], vlo[a]);
            atomicMax(&field_wg_bounds[a + 3u], vhi[a]);
        }
    }
    // O índice dos blocos ganhos: a posição deles no grupo e a base do grupo (um atômico por grupo).
    brick_allocate_won_field(lid);
    if (lid < 3u) {
        atomicMin(&field_data_atomic[lid], brick_ordered(atomicLoad(&field_wg_bounds[lid])));
        atomicMax(&field_data_atomic[lid + 3u], brick_ordered(atomicLoad(&field_wg_bounds[lid + 3u])));
    }
}

