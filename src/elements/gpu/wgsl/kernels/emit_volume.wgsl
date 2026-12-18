// O nascer pelo volume (spec 047, T051): cada candidata do passo sorteia um ponto uniforme na caixa de um `FogVolume` e
// nasce com a probabilidade da densidade da grade ali (trilinear) vezes `shape_b.w` (1 ÷ a densidade em que todas
// nascem) — a taxa de nascimentos de cada lugar é proporcional à densidade dele. A grade é a do volume (`volume_grid`,
// as palavras dela: `shape_a.w` por nó, a densidade na primeira). Os vetores da forma: `shape_a` o centro local ao
// bloco (xyz), `shape_b` as meias-medidas da caixa, `shape_c` os nós por eixo, `shape_s` o bloco do centro.
// Requer: struct EmitterParams; recursos `emit_params`, `volume_grid`; emit_point_types (`emit_rand`), o relógio e o
// anel da emissão, `emit_store`.

/** A densidade relativa da grade no ponto `u` da caixa (cada eixo em [0, 1]). */
fn volume_density(u: vec3f) -> f32 {
    let n = vec3u(emit_params.shape_c.xyz);
    let words = max(u32(emit_params.shape_a.w), 1u);
    let g = u * vec3f(n - vec3u(1u));
    let cell = min(vec3u(floor(g)), n - vec3u(2u));
    let f = g - vec3f(cell);
    var sum = 0.0;
    for (var k = 0u; k < 8u; k++) {
        let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
        let c = cell + o;
        let t = mix(vec3f(1.0) - f, f, vec3f(o));
        sum += volume_grid[(c.x + n.x * (c.y + n.y * c.z)) * words] * t.x * t.y * t.z;
    }
    return max(sum, 0.0);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_volume_spawn_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= emit_spawn_count()) { return; }
    let i = emit_emitted() + k;
    let seed = emit_params.seed;
    let u = vec3f(emit_rand(i, seed, 3u), emit_rand(i, seed, 4u), emit_rand(i, seed, 5u));
    // A candidata nasce com a probabilidade da densidade do lugar.
    if (emit_rand(i, seed, 6u) >= volume_density(u) * emit_params.shape_b.w) { return; }
    let ring = particle_sources[emit_params.source_slot].ring;
    let slot = emit_ring_slot(ring, k);
    if (slot == NONE) { return; }
    emitted_attributes = ParticleAttributes();
    let p = emit_fn(i, emit_time(), seed, emit_fn_params(emit_params.record_slot));
    let point = emit_params.shape_a.xyz + (2.0 * u - 1.0) * emit_params.shape_b.xyz;
    emit_store(slot, ring, i, p, point + p.position, p.velocity, vec3i(emit_params.shape_s.xyz));
}
