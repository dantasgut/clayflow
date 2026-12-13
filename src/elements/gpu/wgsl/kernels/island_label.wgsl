// As ilhas do solver de corpos rígidos (spec 046, R12): os corpos ligados por contato formam uma ilha, e a ilha dorme e
// acorda inteira — um corpo parado no meio de uma pilha que ainda se mexe não dorme sozinho (sem a gravidade dele a
// pilha perderia o apoio), e um corpo que chega acorda tudo o que toca.
//
// O rótulo de cada corpo é o menor índice de corpo da ilha dele, achado na GPU a cada passo por rodadas com orçamento:
// em cada rodada, cada par em contato (entre dois corpos que se movem) dá aos dois o menor dos rótulos deles, e cada
// corpo salta para o rótulo do corpo que o rótulo dele aponta (o salto de ponteiro encurta as cadeias à metade). Com
// as rodadas esgotadas antes do fim, a ilha fica partida em pedaços, cada um com o seu rótulo: dormem e acordam em
// separado, sem erro de contato.
//
// Depois: cada corpo soma o tempo parado (com o limiar e o tempo dos corpos de partículas; spec 045, T047) e atende o
// pedido do autor; o corpo que não está parado há meio segundo mantém a ilha dele acordada. O fechamento do passo
// (`rb_lcp_commit.wgsl`) põe para dormir os corpos das ilhas que ninguém manteve acordadas.
// Requer: `rb_params`, `contact_counter`, `collision_contacts`, `bodies`, `body_split`, `rb_island_label`,
// `rb_island_awake`, `rb_island_before` (a cópia dos rótulos: cada meia rodada lê dela, e o resultado não depende da
// ordem das invocações — a simulação é a mesma a cada execução), `body_sleep_requests`.

// O tempo parado (s) para a ilha dormir: o dos corpos de partículas (`BODY_SLEEP_TIME`).
const RB_SLEEP_TIME: f32 = 0.5;

fn rb_island_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

// O começo: cada corpo é a ilha dele, e nenhuma está marcada como acordada.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_island_begin_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = rb_island_index(gid3, nwg);
    if (i >= rb_params.body_count) { return; }
    atomicStore(&rb_island_label[i], i);
    atomicStore(&rb_island_awake[i], 0u);
}

// Uma rodada, os pares: os dois corpos de cada par em contato ficam com o menor dos rótulos deles.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_island_link_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = rb_island_index(gid3, nwg);
    if (ci >= min(contact_counter[0], rb_params.max_contacts)) { return; }
    if (collision_contacts[ci].first != ci) { return; }
    let i = collision_contacts[ci].body_a;
    let j = collision_contacts[ci].body_b;
    if (j == NONE || j >= rb_params.body_count) { return; }
    if (bodies[j].pos.w == 0.0) { return; }
    // Os rótulos lidos são os da cópia feita antes da rodada: o resultado não depende da ordem das invocações.
    let least = min(rb_island_before[i], rb_island_before[j]);
    atomicMin(&rb_island_label[i], least);
    atomicMin(&rb_island_label[j], least);
}

// Uma rodada, o salto: cada corpo passa ao rótulo do corpo que o rótulo dele aponta.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_island_jump_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = rb_island_index(gid3, nwg);
    if (i >= rb_params.body_count) { return; }
    atomicMin(&rb_island_label[i], rb_island_before[rb_island_before[i]]);
}

// A cópia dos rótulos antes de cada metade da rodada (os pares e o salto leem dela).
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_island_copy_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = rb_island_index(gid3, nwg);
    if (i >= rb_params.body_count) { return; }
    rb_island_before[i] = atomicLoad(&rb_island_label[i]);
}

// O tempo parado de cada corpo (`_rb_pad.x`) e a ilha acordada, a cada passo (a trajetória não depende da taxa de
// quadros): o corpo parado — abaixo de 5 cm/s e de 0,25 rad/s, o limiar dos corpos de partículas (spec 045, T047) — e
// apoiado (com contato; o que já dorme fica dormindo sem ele) soma o tempo; o que não está parado há `RB_SLEEP_TIME`
// mantém a ilha dele acordada. O pedido novo do autor (`wake()`/`sleep()`, `BodySleepControl`) zera o tempo ou o leva ao
// do sono. Sem o temporizador, o sono dispararia no ponto de retorno de qualquer oscilação.
@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_island_mark_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = rb_island_index(gid3, nwg);
    if (i >= rb_params.body_count) { return; }
    if (bodies[i].pos.w == 0.0) { return; }
    let vel = bodies[i].vel.xyz;
    let omega = bodies[i].omega.xyz;
    let sleep_sq = rb_params.sleep_lin_threshold * rb_params.sleep_lin_threshold;
    var timer = bodies[i]._rb_pad.x;
    let request = rb_sleep_request(bodies[i].sleep_control);
    if (request != bodies[i].sleep_served) {
        timer = select(0.0, RB_SLEEP_TIME, (request & 1u) != 0u);
        bodies[i].sleep_served = request;
    } else {
        let still = dot(vel, vel) < sleep_sq && dot(omega, omega) < sleep_sq * 25.0;
        let held = body_split[i] > 0u || timer >= RB_SLEEP_TIME;
        timer = select(0.0, timer + rb_params.dt_frame, sleep_sq > 0.0 && still && held);
    }
    bodies[i]._rb_pad = vec4f(timer, bodies[i]._rb_pad.yzw);
    if (timer < RB_SLEEP_TIME) { atomicMax(&rb_island_awake[atomicLoad(&rb_island_label[i])], 1u); }
}

// O pedido do autor no slot `slot` (0 sem pedido: o pool dos pedidos pode faltar no corpo cru de outro schema).
fn rb_sleep_request(slot: u32) -> u32 {
    if (slot >= arrayLength(&body_sleep_requests)) { return 0u; }
    return body_sleep_requests[slot].request;
}
