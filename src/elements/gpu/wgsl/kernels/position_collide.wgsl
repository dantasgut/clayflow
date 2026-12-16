// Colisão dos corpos resolvidos por posição (XPBD e FEM; a fase comum, spec 045, R4) com os colliders (spec 010): a
// posição prevista sai de dentro de cada collider antes da atualização da velocidade, com o atrito contra o sólido (spec
// 046, T061) — a velocidade vem do deslocamento corrigido. Só é
// despachado com colliders na cena (sem eles, a trajetória é a de antes, bit a bit).

@compute @workgroup_size(WORKGROUP_SIZE)
fn position_collide_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    collider_time = time_substep(position_step.iteration, position_step.substeps);
    collider_back = time_step(time.steps) - collider_time;
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= position_step.count || !pool_live(live[i >> 5u], i)) { return; }
    if (particles[i].pos.w == 0.0) { return; }  // partícula fixada
    // O corpo que dorme (spec 045, T047) não avança: nada a colidir. Acorda por contato (T096): a partícula tocada por um
    // sólido que se move ganha a velocidade do ponto dele — a marca do sono a vê, e o corpo acorda no quadro seguinte.
    if (body_sleeping(u32(particles[i].block.w))) {
        let at = particles[i].pos.xyz;
        var near = collision_near_begin(at, position_step.radius);
        while (collision_near_next(&near)) {
            let c = collider_set_contact(near.shape, at);
            if (c.hit.dist - c.margin < position_step.radius && collider_owner_moves(c.owner)) {
                particles[i].vel = vec4f(collider_owner_velocity(c.owner, at), particles[i].vel.w);
                break;
            }
        }
        return;
    }
    // Colisão contínua desde o começo do substep (a varredura comum, spec 046): a partícula rápida não atravessa um
    // sólido fino.
    var p = collision_sweep(particles[i].pos.xyz, particles[i].pred.xyz, position_step.radius);
    // Com a reação nos corpos rígidos (P7): a partícula chega com a velocidade das posições (a massa inversa em `pos.w`),
    // e o corpo recebe no máximo o que ela foi empurrada para fora (Δx / dt): a velocidade das posições carrega também
    // o puxão das restrições (as arestas do pano), que não é contato. O atrito contra o sólido, pelo material do corpo
    // da partícula (o estático e o dinâmico).
    let dt = max(time_substep_dt(position_step.substeps), 1e-9);
    let material = material_of(body_of(particles[i].block));
    contact_push_out_frictional(
        &p, position_step.radius, particles[i].pos.xyz, 1.0 / dt, 1.0 / particles[i].pos.w,
        1.0 / f32(max(position_step.substeps * time.steps, 1u)),
        vec2f(material.static_friction, material.dynamic_friction), material.restitution,
        material_rules_pack(material.friction_combine, material.restitution_combine), particles[i].body_vel.xyz,
    );
    particles[i].pred = vec4f(p, particles[i].pred.w);
}
