// A velocidade do centro de massa de cada corpo mole (C23), uma vez por quadro, antes dos subpassos: as somas do
// momento e da massa das partículas soltas de cada registro de corpo (`block.w`), por átomos em ponto fixo, e a razão
// gravada em cada partícula (`body_vel`). A colisão a lê para decidir o quique (`contact_push_out_frictional`): o corpo
// pousado que vibra tem o centro parado e não quica — a oscilação elástica dos nós passava do limiar e o quique a
// realimentava.
// Requer: `position_step`, `particles`, `live`, `pool_live`, `soft_body_momentum`.

// O ponto fixo das somas (kg·m/s e kg): 1/4096 de passo; um corpo de mil nós de 1 kg a 30 m/s cabe com folga.
const SOFT_MOMENTUM_FIXED: f32 = 4096.0;

@compute @workgroup_size(WORKGROUP_SIZE)
fn soft_momentum_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let r = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (4u * r + 3u >= arrayLength(&soft_body_momentum)) { return; }
    atomicStore(&soft_body_momentum[4u * r], 0);
    atomicStore(&soft_body_momentum[4u * r + 1u], 0);
    atomicStore(&soft_body_momentum[4u * r + 2u], 0);
    atomicStore(&soft_body_momentum[4u * r + 3u], 0);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn soft_momentum_sum_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= position_step.count || !pool_live(live[i >> 5u], i)) { return; }
    // A partícula fixa (massa infinita) não entra: o centro é o das soltas.
    let w = particles[i].pos.w;
    let r = u32(particles[i].block.w);
    if (w <= 0.0 || 4u * r + 3u >= arrayLength(&soft_body_momentum)) { return; }
    let m = 1.0 / w;
    let p = vec3i(round(clamp(m * particles[i].vel.xyz * SOFT_MOMENTUM_FIXED, vec3f(-2.0e9), vec3f(2.0e9))));
    atomicAdd(&soft_body_momentum[4u * r], p.x);
    atomicAdd(&soft_body_momentum[4u * r + 1u], p.y);
    atomicAdd(&soft_body_momentum[4u * r + 2u], p.z);
    atomicAdd(&soft_body_momentum[4u * r + 3u], i32(round(min(m * SOFT_MOMENTUM_FIXED, 2.0e9))));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn soft_momentum_spread_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= position_step.count || !pool_live(live[i >> 5u], i)) { return; }
    let r = u32(particles[i].block.w);
    var v = vec3f(0.0);
    if (4u * r + 3u < arrayLength(&soft_body_momentum)) {
        let m = f32(atomicLoad(&soft_body_momentum[4u * r + 3u]));
        if (m > 0.0) {
            v = vec3f(
                f32(atomicLoad(&soft_body_momentum[4u * r])),
                f32(atomicLoad(&soft_body_momentum[4u * r + 1u])),
                f32(atomicLoad(&soft_body_momentum[4u * r + 2u])),
            ) / m;
        }
    }
    particles[i].body_vel = vec4f(v, 0.0);
}
