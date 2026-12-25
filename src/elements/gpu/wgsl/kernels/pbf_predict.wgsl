// portado de legacy/elements/physics/gpu/wgsl/kernels/pbf_predict.wgsl.ts
// Campos de força (spec 009): os campos prontos (pool `FieldBuiltinRecord`) e as funções `field` (pool da forma de cada
// uma, spec 031), ligados pela C2 (ponto `field`).
// Grupo 2: conjunto de colliders (`collider_set.wgsl`), para a adesão (spec 030).

@compute @workgroup_size(WORKGROUP_SIZE)
fn pbf_predict_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    // Tempo da iteração: escolhe a cópia do passo nos colliders de superfície (spec 010).
    collider_time = time_substep(pbf_params.iteration, pbf_params.substeps);
    collider_back = time_step(time.steps) - collider_time;
    // Índice linear: despacho distribuído em x/y dentro do limite por dimensão (Dispatcher.invocations).
    let gid = vec3u(gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE, 0u, 0u);
    let i = gid.x;
    if (i >= pbf_params.particle_count || !pool_live(live[i >> 5u], i)) { return; }
    // O corpo que dorme (spec 045, T047): o começo do substep é onde ele está, parado.
    // O corpo estático (spec 045, T049; a marca na linha dele) também fica parado, desde o primeiro quadro.
    if (body_sleeping(u32(particles[i].block.w)) || fluid_materials[u32(particles[i].block.w)].fixed != 0u) {
        particles[i].posOld = particles[i].pos;
        particles[i].vel = vec4f(0.0, 0.0, 0.0, particles[i].vel.w);
        return;
    }

    let dt = pbf_params.dt;
    let g  = pbf_params.gravity;

    var p = particles[i];

    // Salva posição anterior ao substep
    p.posOld = p.pos;

    // Semi-implicit Euler: vel first, then pos
    let v_in = p.vel.xyz;
    p.vel = vec4f(p.vel.xyz + dt * g, 0.0);
    // Campos (spec 009): termo à parte, só quando não são zero — sem campos, a mesma trajetória bit a bit.
    // O material do corpo da partícula (spec 045): a massa e a densidade dos campos (o empuxo) são dele.
    let mat  = fluid_material_index(p.block);
    let mass = fluid_materials[mat].mass;
    let body = FieldBody(1.0 / mass, fluid_materials[mat].rest_density, pbf_params.mass_over_density, 0.0);
    // Os campos de força no mundo (spec 044): a posição absoluta pela âncora do domínio.
    let field = field_accel(WorldPoint(pbf_params.anchor.xyz, p.pos.xyz), v_in, time_substep(pbf_params.iteration, pbf_params.substeps), body);
    if (any(field != vec3f(0.0))) { p.vel = vec4f(p.vel.xyz + dt * field, 0.0); }

    // Adesão às fronteiras (spec 030): uma vez por iteração, junto da gravidade (a colisão roda N vezes no solver). Com
    // tensão superficial, só o arrasto tangencial: a molhagem da borda resolvida vem do ângulo de contato e a força
    // normal fica com a não resolvida, no passe do XSPH (T066e).
    if (fluid_materials[mat].adhesion_tangential > 0.0) {
        var v = p.vel.xyz;
        let normal_accel = select(fluid_materials[mat].adhesion_accel, 0.0, fluid_materials[mat].surface_tension > 0.0);
        fluid_adhesion(
            p.pos.xyz, &v, pbf_params.support, normal_accel, fluid_materials[mat].adhesion_tangential, dt,
            fluid_walls_min(particle_walls.low.xyz, u32(particle_walls.low.w)),
            fluid_walls_max(particle_walls.high.xyz, u32(particle_walls.low.w)),
        );
        p.vel = vec4f(v, 0.0);
    }
    p.pos = vec4f(p.pos.xyz + dt * p.vel.xyz, p.pos.w);
    // A massa e a restituição do material, para a colisão ler (ela já usa todas as ligações que o adaptador mínimo
    // permite): em `curl.xy`, livre até a vorticidade deste substep gravar a dela.
    p.curl = vec4f(mass, fluid_materials[mat].restitution, 0.0, p.curl.w);
    // A pressão do subpasso começa em zero; cada iteração soma a dela (`pbf_density_lambda`).
    p.pressure = 0.0;

    particles[i] = p;
}
