// Juntar e devolver (P7): as passadas por pool do contato entre partículas de solvers diferentes
// (`particle_contact.wgsl`). O pool é lido e escrito pelo registro gerado do esquema dele, pelos acessores do módulo do
// pool (`ParticleContactFlow`): `contact_pool_position(i)`, `contact_pool_velocity(i)`, `contact_pool_inv_mass(i)` (o
// que o corpo mole guarda, ou o do material do corpo da partícula), `contact_pool_radius(i)` (o da partícula, ou o do
// pool), `contact_pool_pressure(i)` (o termo de pressão p V² do fluido; −1 no sólido), `contact_pool_volume(i)` (o
// volume da partícula de fluido), `contact_pool_permeability(i)` (a do material do nó de corpo mole, C21),
// `contact_pool_move(i, dx)` e
// `contact_pool_push(i, dv)`.
// Requer: os acessores do pool; pool_live; time; `contact_kind`, `contact_round`, `contact_live`, `contact_proxies`,
// `contact_state`, `contact_deltas`, `contact_pressure`, `contact_face_delta`.

// As partículas retiradas do fluido ficam abaixo disto (`FLUID_RETIRED_Y`): fora do contato.
const CONTACT_POOL_RETIRED_Y: f32 = -1.0e6;

// Juntar: a partícula `i` do pool vai para a lista comum em `base + i` (o centro e o raio; a velocidade e o inverso da
// massa).
@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_contact_gather_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= contact_kind.count) { return; }
    let o = contact_kind.base + i;
    let p = contact_pool_position(i);
    if (!pool_live(contact_live[i >> 5u], i) || p.y < CONTACT_POOL_RETIRED_Y || !all(p == p)) {
        contact_proxies[o] = vec4f(0.0, 0.0, 0.0, -1.0);
        contact_state[o] = vec4f(0.0);
        contact_pressure[o] = vec4f(-1.0, 0.0, 0.0, 0.0);
        return;
    }
    contact_proxies[o] = vec4f(p, contact_pool_radius(i));
    contact_state[o] = vec4f(contact_pool_velocity(i), contact_pool_inv_mass(i));
    contact_pressure[o] = vec4f(
        contact_pool_pressure(i), contact_pool_volume(i), contact_pool_permeability(i), 0.0,
    );
}

// Devolver: a correção da partícula `i` do pool — a posição sai da sobreposição e a velocidade perde a aproximação. No
// solver de grade (MPM,
// `by_velocity`) o volume do material é o do campo de velocidade da grade, não o das posições: a partícula movida de
// lugar não encontraria resistência — a correção de posição entra como velocidade (Δx no tempo do quadro), que a grade
// vê e a pressão do material responde.
@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_contact_scatter_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= contact_kind.count) { return; }
    let o = contact_kind.base + i;
    var delta = contact_deltas[2u * o];
    var dv = contact_deltas[2u * o + 1u].xyz;
    // A parte da partícula nas faces (C11): a média das sobreposições somadas por átomos, junto com a dos pares dela; e o
    // impulso da pressão do fluido nas faces (C34), somado.
    let f = CONTACT_FACE_WORDS * o;
    let faces = atomicExchange(&contact_face_delta[f + 3u], 0);
    if (faces > 0) {
        let share = 1.0 / (CONTACT_FACE_FIXED * f32(faces));
        delta = vec4f(delta.xyz + share * vec3f(
            f32(atomicExchange(&contact_face_delta[f], 0)),
            f32(atomicExchange(&contact_face_delta[f + 1u], 0)),
            f32(atomicExchange(&contact_face_delta[f + 2u], 0)),
        ), 1.0);
        dv += share * vec3f(
            f32(atomicExchange(&contact_face_delta[f + 4u], 0)),
            f32(atomicExchange(&contact_face_delta[f + 5u], 0)),
            f32(atomicExchange(&contact_face_delta[f + 6u], 0)),
        );
    }
    let force = vec3f(
        f32(atomicExchange(&contact_face_delta[f + 8u], 0)),
        f32(atomicExchange(&contact_face_delta[f + 9u], 0)),
        f32(atomicExchange(&contact_face_delta[f + 10u], 0)),
    ) / CONTACT_FACE_FIXED;
    if (any(force != vec3f(0.0))) {
        dv += force;
        delta.w = 1.0;
    }
    if (delta.w == 0.0) { return; }
    // Nos solvers por partícula a saída da sobreposição muda só a posição; a velocidade perde a aproximação (`dv`). Se a
    // correção de posição também virasse velocidade, a partícula leve (o nó do pano) empurrada para fora de um fluido
    // pesado sairia lançada a cada quadro, e o pano pularia sob a carga (spec 045, T051).
    let frame_dt = max(f32(max(time.steps, 1u)) * time.stepDt, 1e-6);
    var push = dv;
    if (contact_kind.by_velocity != 0u) {
        let slots = f32(max(contact_round.slots, 1u));
        if (contact_round.interleaved != 0u) {
            // A grade anda entre as rodadas: a sobreposição sai no próximo subpasso.
            push += delta.xyz * slots / frame_dt;
        } else {
            // A posição não mudou entre as rodadas: cada uma vê a mesma sobreposição e leva a sua parte dela.
            push += delta.xyz / (frame_dt * slots);
        }
    } else {
        contact_pool_move(i, delta.xyz);
    }
    contact_pool_push(i, push);
}
