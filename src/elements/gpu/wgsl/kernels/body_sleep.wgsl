// O sono dos corpos de partículas (spec 045, T047; R6). Três passadas por quadro, depois dos solvers:
//   - limpa: a marca de movimento de cada registro de corpo volta a zero (`body_sleep_moving`, um u32 por registro);
//   - marca (uma por pool de partículas): a partícula acima da velocidade de sono marca o corpo dela como em movimento;
//   - decide (uma invocação por registro): o tempo seguido sem nenhuma partícula em movimento cresce; passado o tempo de
//     sono, o corpo dorme; o pedido novo do autor (`BodySleepControl`, que a CPU muda) acorda ou adormece já. O
//     estado vai para a fatia atual do canal `BodySleep` a partir da anterior.
// Os solvers leem a fatia mais recente (`body_sleeping`) e não avançam o corpo que dorme.
// Requer: WORKGROUP_SIZE, time, body_sleep_params, body_records, body_sleep_requests, body_sleep_moving, body_sleep,
// body_sleep_previous. A
// marca fica em `body_sleep_mark.wgsl`.

// O tempo seguido parado até dormir (s).
const BODY_SLEEP_TIME: f32 = 0.5;
// A marca do corpo que pode dormir (`BODY_FLAG.sleeps`).
const BODY_SLEEPS: u32 = 8u;
// A marca do corpo estático (`BODY_FLAG.fixed`).
const BODY_FIXED: u32 = 4u;
// A marca do corpo rígido (`BODY_FLAG.rigid`): o sono dele vem da ilha do solver.
const BODY_RIGID: u32 = 16u;

@compute @workgroup_size(WORKGROUP_SIZE)
fn body_sleep_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= body_sleep_params.records) { return; }
    atomicStore(&body_sleep_moving[i], 0u);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn body_sleep_decide_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= body_sleep_params.records) { return; }
    // A fatia anterior (zerada no canal novo: acordado, sem tempo parado).
    let before = body_sleep_previous[i];
    // O pedido do autor, no recurso dele (o registro guarda o slot).
    let request = body_sleep_requests[body_records[i].sleep_control].request;
    var state = before;
    // O corpo estático (`BODY_FLAG.fixed`; spec 045, T049) não entra em nenhuma fase: dorme sempre, e nenhum pedido o
    // acorda — as portas do sono nos solvers o deixam parado, inclusive no fluido (as partículas de contorno).
    let flags = body_records[i].flags;
    if ((flags & BODY_FIXED) != 0u) {
        state = BodySleep(BODY_SLEEP_TIME, 1u, request, 0u);
    } else if ((flags & BODY_RIGID) != 0u && (flags & BODY_SLEEPS) != 0u) {
        // O corpo rígido dinâmico: a ilha do solver decidiu a cada passo, e a passada dele já copiou o estado.
        return;
    } else if ((flags & BODY_SLEEPS) == 0u) {
        // O corpo que não pode dormir (o fluido; `BODY_FLAG.sleeps`) fica acordado.
        state = BodySleep(0.0, 0u, request, 0u);
    } else if (request != before.served) {
        // O pedido do autor: dormir (bit 1) ou acordar já, com o tempo parado do pedido.
        state.asleep = request & 1u;
        state.rest_time = select(0.0, BODY_SLEEP_TIME, state.asleep != 0u);
        state.served = request;
    } else if (atomicLoad(&body_sleep_moving[i]) != 0u) {
        state.rest_time = 0.0;
        state.asleep = 0u;
    } else if (state.asleep == 0u) {
        state.rest_time += f32(time.steps) * time.stepDt;
        state.asleep = select(0u, 1u, state.rest_time >= BODY_SLEEP_TIME);
    }
    body_sleep[i] = state;
}
