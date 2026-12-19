// As partículas como fontes do gás (spec 047, T060): o depósito de um sistema num `GasVolume`. Cada partícula viva dá
// aos oito voxels em volta dela (pesos trilineares) a fumaça que ela solta no passo — a quantidade do depósito por
// segundo, vezes o tempo do passo, sobre o volume do voxel — e o calor que essa fumaça carrega (a densidade vezes os
// kelvins da partícula acima da temperatura ambiente). Três passes sobre a fatia mais recente do gás, antes do passo
// dele no quadro: `gas_deposit_mark_main` põe na tabela os blocos que as partículas tocam e ainda não estão nela (a inserção
// comum das tabelas de blocos; os novos levam a marca de recém-chegados); `gas_deposit_fresh_main` zera o estado
// deles; `gas_deposit_main` soma nas fontes do volume (ponto fixo, soma atômica: não depende da ordem) e marca os
// blocos com conteúdo. O passo do gás, logo depois, recolhe as fontes na advecção e as zera.
// Requer: particles, as palavras do depósito (`particle_deposit.wgsl`), pd_life, PARTICLE_ALIVE, o módulo do desenho
// do layout do sistema, gas, gas_common, a tabela `_gas_live` (leitura e inserção), gas_state, gas_sources.

/** A partícula `i` do sistema: viva e dentro da caixa do gás? A posição dela na grade (voxels) e o slot no pool. */
struct GasParticle {
    live: bool,
    g: vec3f,
    slot: u32,
}

fn gas_particle(i: u32) -> GasParticle {
    var out = GasParticle(false, vec3f(0.0), 0u);
    if (i >= pd_body[PD_COUNT]) { return out; }
    if (pd_body[PD_LIFE] != NONE && (pd_life[(pd_body[PD_LIFE] + i) * 4u + 3u] & PARTICLE_ALIVE) == 0u) {
        return out;
    }
    out.slot = pd_body[PD_FIRST] + i;
    let base = out.slot * pd_body[PD_STRIDE];
    var block = vec3i(0);
    if (pd_body[PD_BLOCK] != NONE) { block = bitcast<vec4i>(particles[base + pd_body[PD_BLOCK]]).xyz; }
    let pos = particles[base + pd_body[PD_POS]].xyz;
    if (!all(abs(pos) < vec3f(1e30))) { return out; }
    out.g = gas_grid_point(block, pos);
    // Os oito voxels em volta (os centros deles) dentro da caixa.
    out.live = all(out.g >= vec3f(0.5)) && all(out.g <= vec3f(gas.size.xyz) - vec3f(0.5));
    return out;
}

@compute @workgroup_size(BRICK_INSERT_GROUP_gas_live)
fn gas_deposit_mark_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    brick_insert_begin_gas_live(lid);
    workgroupBarrier();
    let p = gas_particle(gid3.x + gid3.y * nwg.x * BRICK_INSERT_GROUP_gas_live);
    if (p.live) {
        let lo = vec3i(floor(p.g - vec3f(0.5))) >> vec3u(3u);
        let hi = (vec3i(floor(p.g - vec3f(0.5))) + vec3i(1)) >> vec3u(3u);
        for (var z = lo.z; z <= hi.z; z++) {
            for (var y = lo.y; y <= hi.y; y++) {
                for (var x = lo.x; x <= hi.x; x++) {
                    brick_insert_once_gas_live(vec3i(x, y, z), GAS_BLOCK_FRESH);
                }
            }
        }
    }
    brick_allocate_won_gas_live(lid);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_deposit_fresh_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let brick = i / BRICK_VOXELS;
    if (brick >= min(atomicLoad(&gas_table_live[GAS_COUNT_WORD]), gas.size.w)) { return; }
    if ((atomicLoad(&gas_table_live[brick_word_gas_live(brick) + 3u]) & GAS_BLOCK_FRESH) == 0u) { return; }
    for (var c = 0u; c < GAS_WORDS; c++) { gas_state[i * GAS_WORDS + c] = 0.0; }
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_deposit_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let p = gas_particle(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE);
    if (!p.live) { return; }
    let voxel = gas_voxel();
    let smoke = pd_f32(PD_AMOUNT) * gas_dt() / (voxel * voxel * voxel);
    var warmth = 0.0;
    if ((pd_body[PD_FIELDS] & PD_FIELD_TEMPERATURE) != 0u) {
        warmth = particle_look_temperature(p.slot, pd_f32(PD_KELVIN)) - gas.lift.w;
    }
    let q = p.g - vec3f(0.5);
    let base = vec3i(floor(q));
    let f = q - vec3f(base);
    for (var k = 0u; k < 8u; k++) {
        let o = vec3i(i32(k & 1u), i32((k >> 1u) & 1u), i32(k >> 2u));
        let cell = base + o;
        let brick = brick_find_gas_live(cell >> vec3u(3u));
        // O bloco que não coube na capacidade fica de fora.
        if (brick == NONE) { continue; }
        let t = mix(vec3f(1.0) - f, f, vec3f(o));
        let amount = smoke * t.x * t.y * t.z;
        let at = brick_interior_at(brick, cell & vec3i(7)) * 2u;
        atomicAdd(&gas_sources[at], u32(amount * GAS_SOURCE_DENSITY + 0.5));
        atomicAdd(&gas_sources[at + 1u], bitcast<u32>(i32(round(amount * warmth * GAS_SOURCE_HEAT))));
        atomicOr(&gas_table_live[brick_word_gas_live(brick) + 3u], GAS_BLOCK_CONTENT);
    }
}
