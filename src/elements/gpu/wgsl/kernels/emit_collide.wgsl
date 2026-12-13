// Colisão das partículas de um emissor com os colliders (spec 010), depois do passo (`emit_update`): a partícula viva
// sai de dentro de cada collider (plano, caixa, esfera, superfície), a velocidade normal entrante é refletida com
// restituição e o vértice da nuvem acompanha. Só é despachado com colliders na cena. Os colliders chegam no referencial
// da âncora das partículas (`collider_counts.anchor`); a partícula vai a ele pela diferença exata de blocos e volta com o
// deslocamento que a colisão deu (spec 044).
// Requer: structs EmitterParams, ComputeParticle; collider_set; emit_frame; position_block; recursos `emit_params`,
// `emit_particles`, `emit_vertices`.

const EMIT_RESTITUTION: f32 = 0.3;

@compute @workgroup_size(WORKGROUP_SIZE)
fn emit_collide_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    collider_time = emit_time();
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= emit_params.capacity) { return; }
    var q = emit_particles[i];
    if (q.ageAndLife.y <= 0.0) { return; }
    let same = all(q.block.xyz == collider_counts.anchor.xyz);
    let before = relative_point(q.block.xyz, q.position.xyz, collider_counts.anchor.xyz, vec3f(0.0));
    var v = q.velocity.xyz;
    // Colisão contínua desde o começo do passo (a atualização andou `v · dt`; a varredura comum, spec 046).
    var p = collision_sweep(before - v * emit_dt(), before, 0.0);
    contact_push_out(&p, &v, 0.0, EMIT_RESTITUTION);
    // No bloco da âncora, o ponto que a colisão devolveu; noutro, o ponto da partícula mais o que ela andou.
    q.position = vec4f(select(q.position.xyz + (p - before), p, same), q.position.w);
    q.velocity = vec4f(v, q.velocity.w);
    emit_particles[i] = q;
    p = emit_object(emit_frame(), q.block.xyz, q.position.xyz);
    let o = i;
    emit_vertices[o].px = p.x;
    emit_vertices[o].py = p.y;
    emit_vertices[o].pz = p.z;
}
