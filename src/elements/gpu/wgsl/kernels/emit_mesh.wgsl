// A malha de uma fonte de partículas (spec 047, T023): a leitura dos vértices e dos índices (de 16 ou de 32 bits) e o
// sorteio de um ponto da superfície por área — o triângulo pela tabela acumulada dos pesos (busca binária) e o ponto
// por coordenadas baricêntricas uniformes; a normal do triângulo.
// Requer: struct EmitterParams; recursos `emit_params`, `mesh_vertices`, `mesh_indices`, `mesh_cumulative`, `mesh_meta`;
// emit_point_types (`emit_rand`).

/** O índice `i` da malha. */
fn mesh_index(i: u32) -> u32 {
    if (emit_params.mesh_index_u16 != 0u) {
        let w = mesh_indices[i >> 1u];
        return (w >> ((i & 1u) * 16u)) & 0xFFFFu;
    }
    return mesh_indices[i];
}

/** A posição do vértice `v` (a primeira palavra do registro dele). */
fn mesh_position(v: u32) -> vec3f {
    let o = v * emit_params.mesh_stride;
    return vec3f(mesh_vertices[o], mesh_vertices[o + 1u], mesh_vertices[o + 2u]);
}

struct MeshPoint {
    position: vec3f,
    normal: vec3f,
}

/** Um ponto da superfície sorteado por área para a partícula de índice global `i` (no espaço do objeto). */
fn mesh_sample(i: u32) -> MeshPoint {
    let tris = emit_params.mesh_tris;
    let total = mesh_meta[1];
    let u = min(u32(emit_rand(i, emit_params.seed, 3u) * f32(total)), max(total, 1u) - 1u);
    // O maior triângulo `t` com o acumulado (exclusivo) ≤ u.
    var lo = 0u;
    var hi = tris - 1u;
    for (var k = 0u; k < 32u && lo < hi; k++) {
        let mid = (lo + hi + 1u) >> 1u;
        if (mesh_cumulative[mid] <= u) { lo = mid; } else { hi = mid - 1u; }
    }
    let p0 = mesh_position(mesh_index(3u * lo));
    let p1 = mesh_position(mesh_index(3u * lo + 1u));
    let p2 = mesh_position(mesh_index(3u * lo + 2u));
    let su = sqrt(emit_rand(i, emit_params.seed, 4u));
    let r2 = emit_rand(i, emit_params.seed, 5u);
    let position = (1.0 - su) * p0 + su * (1.0 - r2) * p1 + su * r2 * p2;
    let n = cross(p1 - p0, p2 - p0);
    return MeshPoint(position, select(vec3f(0.0, 1.0, 0.0), normalize(n), dot(n, n) > 0.0));
}

/**
 * O nascer pela malha (spec 047, T023): como o nascer comum, com o ponto e a normal sorteados na malha (a velocidade
 * pela normal, `shape_s.x`) somados ao que a função `emit` der; pela matriz de mundo da entidade da fonte.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_mesh_spawn_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= emit_spawn_count() || mesh_meta[1] == 0u) { return; }
    let ring = particle_sources[emit_params.source_slot].ring;
    let slot = emit_ring_slot(ring, k);
    if (slot == NONE) { return; }
    let i = emit_emitted() + k;
    emitted_attributes = ParticleAttributes();
    let p = emit_fn(i, emit_time(), emit_params.seed, emit_fn_params(emit_params.record_slot));
    let m = mesh_sample(i);
    let f = emit_frame();
    let normal = (f.world * vec4f(m.normal, 0.0)).xyz;
    let push = select(vec3f(0.0), normalize(normal) * emit_params.shape_s.x, dot(normal, normal) > 0.0);
    emit_store(
        slot, ring, i, p, (f.world * vec4f(m.position + p.position, 1.0)).xyz,
        (f.world * vec4f(p.velocity, 0.0)).xyz + push, f.block,
    );
}
