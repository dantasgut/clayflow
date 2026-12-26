// As águas rasas (spec 050, fase F) — o esquema de `water/reference/shallowWater.ts` (Chentanez & Müller, 2010; o
// transporte que conserva o momento de Stelling & Duinmeijer, 2003; a escala das saídas de Mei, Decaudin & Hu, 2007):
// grade deslocada, a profundidade `h` no centro da célula, a velocidade nas faces. O estado de uma célula (i, j) é
// (h, a velocidade em x na face com (i − 1, j), a velocidade em z na face com (i, j − 1), —); as faces da borda do
// domínio são paredes. O chão de uma célula é (a cota do chão, a fonte de água em m/s — chuva, nascente; negativa
// tira —, o nível imposto ou −3e38 sem ele, a profundidade inicial).
//
// Um passo são três programas, cada um lendo `shallow_in` e gravando `shallow_out`:
//   - `shallow_advect_main`: a velocidade levada pelo escoamento, na forma que conserva o momento.
//   - `shallow_depth_main`: a profundidade pelos fluxos das faces com a profundidade a montante, as saídas de cada
//     célula reduzidas na mesma proporção quando levariam mais água do que ela tem; a fonte e o nível imposto.
//   - `shallow_surface_main`: o desnível da superfície acelera a água (a face entre uma célula seca e uma molhada
//     abaixo do chão dela não deixa passar), o atrito do fundo (Manning, implícito) e o limite da velocidade.
// `shallow_seed_main` põe a profundidade inicial, em repouso.
// A célula segurada pela água de partículas (`shallow_held`, spec 050, US4): a profundidade dela é imposta (a da água
// que as partículas ali somam) e o passo da profundidade acumula, em vez de aplicar, o volume que os fluxos das faces
// fariam entrar; a face entre duas células seguradas não tem velocidade (ali a água é das partículas). A célula que
// saiu da região chega com a marca em w e a água que as partículas deixaram: o primeiro passo a solta.
// A borda aberta ao mar (spec 050, T063): com `shallow.sea` ou com a ondulação regular (`shallow.swell`), a célula de
// nível imposto leva a onda que chega do largo (`shallow_open_depth`).
// Requer: WORKGROUP_SIZE, shallow (os parâmetros), shallow_in, shallow_out, shallow_ground, shallow_wake, shallow_held,
// shallow_foam, time, constants, shallow_sea_wave (o ponto: as ondas do mar da cena).

fn shallow_size() -> vec2i {
    return vec2i(i32(shallow.width), i32(shallow.height));
}

fn shallow_index(c: vec2i) -> u32 {
    return u32(c.y) * shallow.width + u32(c.x);
}

// A profundidade da célula `c` (dentro do domínio).
fn shallow_h(c: vec2i) -> f32 {
    return shallow_in[shallow_index(c)].x;
}

// A velocidade em x na face oeste da coluna i (entre i − 1 e i), linha j: a linha presa ao domínio, a coluna a [0, nx];
// as faces da borda valem zero.
fn shallow_u(c: vec2i) -> f32 {
    let n = shallow_size();
    let i = clamp(c.x, 0, n.x);
    if (i <= 0 || i >= n.x) { return 0.0; }
    return shallow_in[shallow_index(vec2i(i, clamp(c.y, 0, n.y - 1)))].y;
}

// A velocidade em z na face sul da linha j (entre j − 1 e j), coluna i.
fn shallow_w(c: vec2i) -> f32 {
    let n = shallow_size();
    let j = clamp(c.y, 0, n.y);
    if (j <= 0 || j >= n.y) { return 0.0; }
    return shallow_in[shallow_index(vec2i(clamp(c.x, 0, n.x - 1), j))].z;
}

// O fluxo (m²/s) pela face oeste da coluna i, linha j, com a profundidade de quem está a montante; fora das linhas do
// domínio, zero.
fn shallow_qx(c: vec2i) -> f32 {
    let n = shallow_size();
    if (c.y < 0 || c.y >= n.y) { return 0.0; }
    let i = clamp(c.x, 0, n.x);
    if (i <= 0 || i >= n.x) { return 0.0; }
    let v = shallow_in[shallow_index(vec2i(i, c.y))].y;
    return v * select(shallow_h(vec2i(i, c.y)), shallow_h(vec2i(i - 1, c.y)), v > 0.0);
}

// O fluxo pela face sul da linha j, coluna i.
fn shallow_qz(c: vec2i) -> f32 {
    let n = shallow_size();
    if (c.x < 0 || c.x >= n.x) { return 0.0; }
    let j = clamp(c.y, 0, n.y);
    if (j <= 0 || j >= n.y) { return 0.0; }
    let v = shallow_in[shallow_index(vec2i(c.x, j))].z;
    return v * select(shallow_h(vec2i(c.x, j)), shallow_h(vec2i(c.x, j - 1)), v > 0.0);
}

fn shallow_cell(gid: vec3u, nwg: vec3u) -> vec3i {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (i >= shallow.width * shallow.height) { return vec3i(0, 0, -1); }
    return vec3i(i32(i % shallow.width), i32(i / shallow.width), i32(i));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_seed_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    shallow_out[u32(at.z)] = vec4f(max(shallow_ground[u32(at.z)].w, 0.0), 0.0, 0.0, 0.0);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_advect_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    let c = at.xy;
    let here = shallow_in[u32(at.z)];
    let scale = shallow.step / shallow.cell;
    var u1 = 0.0;
    if (c.x >= 1) {
        u1 = here.y;
        let depth = 0.5 * (shallow_h(c - vec2i(1, 0)) + here.x);
        if (depth > shallow.dry) {
            // Ao longo de x: os fluxos nos centros das duas células da face, com a velocidade a montante de cada um.
            let left = 0.5 * (shallow_qx(c - vec2i(1, 0)) + shallow_qx(c));
            let right = 0.5 * (shallow_qx(c) + shallow_qx(c + vec2i(1, 0)));
            let along = right * select(shallow_u(c + vec2i(1, 0)), shallow_u(c), right >= 0.0)
                - left * select(shallow_u(c), shallow_u(c - vec2i(1, 0)), left >= 0.0) - here.y * (right - left);
            // Através (z): os fluxos de z nos dois cantos da face.
            let low = 0.5 * (shallow_qz(c - vec2i(1, 0)) + shallow_qz(c));
            let high = 0.5 * (shallow_qz(c + vec2i(-1, 1)) + shallow_qz(c + vec2i(0, 1)));
            let across = high * select(shallow_u(c + vec2i(0, 1)), shallow_u(c), high >= 0.0)
                - low * select(shallow_u(c), shallow_u(c - vec2i(0, 1)), low >= 0.0) - here.y * (high - low);
            u1 = here.y - scale / depth * (along + across);
        }
    }
    var w1 = 0.0;
    if (c.y >= 1) {
        w1 = here.z;
        let depth = 0.5 * (shallow_h(c - vec2i(0, 1)) + here.x);
        if (depth > shallow.dry) {
            let low = 0.5 * (shallow_qz(c - vec2i(0, 1)) + shallow_qz(c));
            let high = 0.5 * (shallow_qz(c) + shallow_qz(c + vec2i(0, 1)));
            let along = high * select(shallow_w(c + vec2i(0, 1)), shallow_w(c), high >= 0.0)
                - low * select(shallow_w(c), shallow_w(c - vec2i(0, 1)), low >= 0.0) - here.z * (high - low);
            let left = 0.5 * (shallow_qx(c - vec2i(0, 1)) + shallow_qx(c));
            let right = 0.5 * (shallow_qx(c + vec2i(1, -1)) + shallow_qx(c + vec2i(1, 0)));
            let across = right * select(shallow_w(c + vec2i(1, 0)), shallow_w(c), right >= 0.0)
                - left * select(shallow_w(c), shallow_w(c - vec2i(1, 0)), left >= 0.0) - here.z * (right - left);
            w1 = here.z - scale / depth * (along + across);
        }
    }
    shallow_out[u32(at.z)] = vec4f(here.x, u1, w1, here.w);
}

// A fração das saídas da célula `c` que cabe na água que ela tem (1 = todas): fora do domínio, 1.
fn shallow_keep(c: vec2i) -> f32 {
    let n = shallow_size();
    if (c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y) { return 1.0; }
    let out = max(0.0, -shallow_qx(c)) + max(0.0, shallow_qx(c + vec2i(1, 0))) + max(0.0, -shallow_qz(c))
        + max(0.0, shallow_qz(c + vec2i(0, 1)));
    let have = shallow_h(c) * shallow.cell / shallow.step;
    return select(1.0, have / max(out, 1e-30), out > have);
}

// O fluxo pela face oeste de `c` com a escala das saídas da célula a montante.
fn shallow_fx(c: vec2i) -> f32 {
    let q = shallow_qx(c);
    return q * select(shallow_keep(c), shallow_keep(c - vec2i(1, 0)), q > 0.0);
}

fn shallow_fz(c: vec2i) -> f32 {
    let q = shallow_qz(c);
    return q * select(shallow_keep(c), shallow_keep(c - vec2i(0, 1)), q > 0.0);
}

// A onda que chega do largo à célula `c` (m acima do nível imposto): a ondulação regular e, com `shallow.sea`, as
// ondas do mar da cena naquele ponto (as mais curtas que `shallow.seaFootprint` ficam de fora).
fn shallow_incoming(c: vec2i) -> f32 {
    var eta = 0.0;
    if (shallow.swell.x > 0.0) { eta = shallow.swell.x * sin(2.0 * PI * time.simulated / shallow.swell.y); }
    if (shallow.sea != 0u) {
        eta += shallow_sea_wave(shallow.origin + vec2f(c) * shallow.cell, shallow.seaFootprint);
    }
    return eta;
}

// A amplitude da onda que um fundo comporta, em frações da profundidade (a altura é o dobro: 0,78, McCowan).
const SHALLOW_BREAKER: f32 = 0.39;

// A célula `c` está no domínio e não tem nível imposto.
fn shallow_free(c: vec2i) -> bool {
    let n = shallow_size();
    if (c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y) { return false; }
    return shallow_ground[shallow_index(c)].z <= -1.0e30;
}

// A profundidade da célula de nível imposto `c` (o chão dela em `ground`). Sem onda do largo, a do nível. Com ela, a
// borda gera a onda que chega e deixa sair a que volta (a condição das características das águas rasas): a onda que
// entra traz o invariante R⁺ = u + 2√(g h) de uma onda simples de altura η sobre a água em repouso de profundidade d —
// 4√(g (d + η)) − 2√(g d); a que sai traz R⁻ = u − 2√(g h) da vizinha livre; a célula fica com h = ((R⁺ − R⁻) / 4)² / g.
// Sem reflexo, é d + η; a onda refletida pela praia passa pela borda sem voltar. Com o nível só imposto (d + η), a
// borda refletia tudo de volta e a faixa ressoava.
fn shallow_open_depth(c: vec2i, ground: vec4f) -> f32 {
    let rest = ground.z - ground.x;
    if (rest <= shallow.dry || (shallow.sea == 0u && shallow.swell.x <= 0.0)) { return max(0.0, rest); }
    // A onda que chega a um fundo raso já quebrou até a altura que ele comporta (a crista e o cavado a 0,39 do fundo:
    // H = 0,78 h, McCowan). Sem este limite a borda rasa punha mais água na crista do que tirava no cavado (que não
    // passa do fundo) e o domínio enchia.
    let limit = SHALLOW_BREAKER * rest;
    let hard = rest + clamp(shallow_incoming(c), -limit, limit);
    var n = vec2i(0);
    if (shallow_free(c + vec2i(1, 0))) { n = vec2i(1, 0); }
    else if (shallow_free(c - vec2i(1, 0))) { n = vec2i(-1, 0); }
    else if (shallow_free(c + vec2i(0, 1))) { n = vec2i(0, 1); }
    else if (shallow_free(c - vec2i(0, 1))) { n = vec2i(0, -1); }
    else { return hard; }
    let b = c + n;
    let beside = shallow_h(b);
    if (beside <= shallow.dry) { return hard; }
    // A velocidade no centro da vizinha, para dentro do domínio.
    let v = 0.5 * vec2f(shallow_u(b) + shallow_u(b + vec2i(1, 0)), shallow_w(b) + shallow_w(b + vec2i(0, 1)));
    let inward = dot(v, vec2f(n));
    let celerity = 0.25 * (4.0 * sqrt(shallow.gravity * hard) - 2.0 * sqrt(shallow.gravity * rest)
        - inward + 2.0 * sqrt(shallow.gravity * beside));
    return max(0.0, celerity) * max(0.0, celerity) / shallow.gravity;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_depth_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    let c = at.xy;
    let here = shallow_in[u32(at.z)];
    let ground = shallow_ground[u32(at.z)];
    let net = shallow_fx(c) - shallow_fx(c + vec2i(1, 0)) + shallow_fz(c) - shallow_fz(c + vec2i(0, 1));
    var h = max(0.0, here.x + shallow.step / shallow.cell * net);
    // A fonte (chuva, nascente; negativa tira água) e o nível imposto (a borda aberta: o mar, o rio que segue).
    h = max(0.0, h + shallow.step * ground.y);
    if (ground.z > -1.0e30) { h = shallow_open_depth(c, ground); }
    // A célula segurada: a profundidade é a imposta, e o volume dos fluxos e da fonte fica acumulado.
    let held = shallow_held[u32(at.z)];
    if (held.x > 0.0 && held.w > 0.0) {
        // A célula que saiu da região das partículas (a marca em w): parte da água que elas deixaram, com os fluxos e a
        // fonte deste passo, e daqui em diante é livre (a marca fica até o acoplamento a apagar).
        h = max(0.0, held.x - 1.0 + shallow.step / shallow.cell * net);
        h = max(0.0, h + shallow.step * ground.y);
        if (ground.z > -1.0e30) { h = shallow_open_depth(c, ground); }
        shallow_held[u32(at.z)] = vec4f(0.0, 0.0, 0.0, 1.0);
    } else if (held.x > 0.0) {
        h = held.x - 1.0;
        shallow_held[u32(at.z)].y = held.y + shallow.step * shallow.cell * (net + shallow.cell * ground.y);
    }
    shallow_out[u32(at.z)] = vec4f(h, here.y, here.z, here.w);
}

// A velocidade da face entre as células `a` (atrás) e `b` (à frente) depois do desnível da superfície, do atrito e do
// limite.
fn shallow_face(v: f32, a: vec2i, b: vec2i) -> f32 {
    if (shallow_held[shallow_index(a)].x > 0.0 && shallow_held[shallow_index(b)].x > 0.0) { return 0.0; }
    let ha = shallow_h(a);
    let hb = shallow_h(b);
    let ba = shallow_ground[shallow_index(a)].x;
    let bb = shallow_ground[shallow_index(b)].x;
    let dry_a = ha <= shallow.dry;
    let dry_b = hb <= shallow.dry;
    if (dry_a && dry_b) { return 0.0; }
    if (dry_a && bb + hb <= ba) { return 0.0; }
    if (dry_b && ba + ha <= bb) { return 0.0; }
    var next = v - shallow.gravity * shallow.step / shallow.cell * ((bb + hb) - (ba + ha));
    // A queda livre (spec 050, US6): a superfície de um lado abaixo do chão do outro — a água do alto sai pela borda
    // na velocidade crítica, √(g h) (a vazão da borda de uma queda), e o que está embaixo não a segura. Sem isto o
    // desnível inteiro da queda acelerava a face até o limite, e o trecho de cima esvaziava.
    if (!dry_a && bb + hb < ba) {
        next = sqrt(shallow.gravity * ha);
    } else if (!dry_b && ba + ha < bb) {
        next = -sqrt(shallow.gravity * hb);
    }
    // O atrito do fundo (Manning), implícito: g n² |v| / h^(4/3).
    if (shallow.manning > 0.0) {
        let depth = max(0.5 * (ha + hb), shallow.dry);
        next /= 1.0 + shallow.step * shallow.gravity * shallow.manning * shallow.manning * abs(next) / pow(depth, 4.0 / 3.0);
    }
    let limit = 0.5 * shallow.cell / shallow.step;
    return clamp(next, -limit, limit);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_surface_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    let c = at.xy;
    let here = shallow_in[u32(at.z)];
    var u = 0.0;
    if (c.x >= 1) { u = shallow_face(here.y, c - vec2i(1, 0), c); }
    var w = 0.0;
    if (c.y >= 1) { w = shallow_face(here.z, c - vec2i(0, 1), c); }
    shallow_out[u32(at.z)] = vec4f(here.x, u, w, here.w);
}

// A esteira dos corpos (spec 050, US7). O estágio dos corpos soma por célula, em ponto fixo (`shallow_wake`): o volume
// submerso dos cascos ali, o impulso que deram à água (o oposto do arrasto) e o volume que deslocaram no quadro por se
// mover. A coluna das células debaixo de um casco leva a mais o volume submerso dele (em repouso a superfície é plana
// e passa por dentro do casco; a água de verdade é a coluna menos esse volume). Uma vez por quadro, antes dos passos,
// em duas passadas sobre o estado: as faces ganham a velocidade do impulso (`shallow_wake_main`); depois a coluna
// recebe o volume deslocado, o volume submerso do quadro fica no w do estado e a soma é zerada
// (`shallow_wake_lift_main`).

// A escala do volume submerso (palavras por m³), a do volume deslocado no quadro (mais fina: o casco que sobe devagar
// desloca pouco por quadro, e arredondado para zero esse volume sumia da conta) e a do impulso (palavras por N·s).
const SHALLOW_WAKE_VOLUME: f32 = 65536.0;
const SHALLOW_WAKE_MOVED: f32 = 16777216.0;
const SHALLOW_WAKE_IMPULSE: f32 = 64.0;
// A fração por quadro com que a coluna vai ao volume submerso (ver `shallow_wake_lift_main`).
const SHALLOW_WAKE_RATE: f32 = 0.1;
// A densidade da água (kg/m³) na conta do impulso.
const SHALLOW_WAKE_DENSITY: f32 = 1000.0;

// A velocidade (x, z) que o impulso dos corpos dá à água da célula `c` (a profundidade lida do estado de entrada).
fn shallow_wake_push(c: vec2i) -> vec2f {
    let n = shallow_size();
    if (c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y) { return vec2f(0.0); }
    let i = shallow_index(c);
    let h = shallow_in[i].x;
    if (h <= shallow.dry) { return vec2f(0.0); }
    let impulse = vec2f(f32(atomicLoad(&shallow_wake[4u * i + 1u])), f32(atomicLoad(&shallow_wake[4u * i + 2u])))
        / SHALLOW_WAKE_IMPULSE;
    return impulse / (SHALLOW_WAKE_DENSITY * h * shallow.cell * shallow.cell);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_wake_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    let i = u32(at.z);
    let c = at.xy;
    let here = shallow_in[i];
    // As faces da célula: a média do empurrão das duas células de cada face.
    var u = here.y;
    if (c.x >= 1) { u += 0.5 * (shallow_wake_push(c - vec2i(1, 0)).x + shallow_wake_push(c).x); }
    var w = here.z;
    if (c.y >= 1) { w += 0.5 * (shallow_wake_push(c - vec2i(0, 1)).y + shallow_wake_push(c).y); }
    let limit = 0.5 * shallow.cell / shallow.step;
    shallow_out[i] = vec4f(here.x, clamp(u, -limit, limit), clamp(w, -limit, limit), here.w);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_wake_lift_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    let i = u32(at.z);
    let here = shallow_in[i];
    let volume = f32(atomicLoad(&shallow_wake[4u * i])) / SHALLOW_WAKE_VOLUME;
    // O que o casco deslocou por se mover (ele desce, a água sai) entra já: é o que levanta a onda e o que o freia.
    let moved = f32(atomicLoad(&shallow_wake[4u * i + 3u])) / SHALLOW_WAKE_MOVED;
    let entered = here.w + moved;
    // O resto vai aos poucos ao volume submerso do quadro: o volume submerso também muda quando é a água que sobe à
    // volta do casco, e essa parte, somada de uma vez, fechava em poucos quadros uma volta de ganho 1 (a água que sai
    // de debaixo do casco levanta o nível à volta, que aumenta o volume submerso) — a coluna e a borda oscilavam.
    var applied = entered + SHALLOW_WAKE_RATE * (volume - entered);
    var h = max(0.0, here.x + (applied - here.w) / (shallow.cell * shallow.cell));
    // Na célula segurada os cascos deslocam as partículas, não a coluna.
    if (shallow_held[i].x > 0.0) {
        applied = 0.0;
        h = here.x;
    }
    shallow_out[i] = vec4f(h, here.y, here.z, applied);
    atomicStore(&shallow_wake[4u * i], 0);
    atomicStore(&shallow_wake[4u * i + 1u], 0);
    atomicStore(&shallow_wake[4u * i + 2u], 0);
    atomicStore(&shallow_wake[4u * i + 3u], 0);
}

// O volume submerso dos corpos que já estavam na água quando ela foi posta: fica no w do estado sem levantar a coluna.
@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_wake_adopt_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    let i = u32(at.z);
    let here = shallow_in[i];
    let adopted = select(f32(atomicLoad(&shallow_wake[4u * i])) / SHALLOW_WAKE_VOLUME, 0.0, shallow_held[i].x > 0.0);
    shallow_out[i] = vec4f(here.x, here.y, here.z, adopted);
    atomicStore(&shallow_wake[4u * i], 0);
    atomicStore(&shallow_wake[4u * i + 1u], 0);
    atomicStore(&shallow_wake[4u * i + 2u], 0);
    atomicStore(&shallow_wake[4u * i + 3u], 0);
}

// A espuma (spec 050, T077): a cobertura por célula (`shallow_foam`, x). Uma vez por quadro, depois dos passos: a
// cobertura é levada pela correnteza (lida de onde a água veio), decai, e cresce onde a água quebra — a frente íngreme
// (a onda que arrebenta, o ressalto), a frente da lâmina que corre no seco (o espraiamento), a base de uma queda (a
// célula que recebe água de uma vizinha cujo chão está acima da superfície dela) e a borda dela. A água agitada da
// região de partículas a põe nas células seguradas (`coupling_exchange_main`). O chão que a água molhou (y): 1 debaixo
// da água; no seco, cai devagar — a areia por onde a lâmina passou segue molhada depois que ela recua.
// `shallow_foam_main` prepara (em `shallow_out`, livre entre os passos); `shallow_foam_swap_main` troca.

// O tempo (s) em que a espuma parada cai a 1/e.
const SHALLOW_FOAM_LIFE: f32 = 4.0;
// A inclinação da superfície a partir da qual a água quebra, e a que dá a taxa cheia.
const SHALLOW_FOAM_STEEP: f32 = 0.3;
// O degrau (em células de altura) a partir do qual a água que desce é uma queda (a margem inclinada com um fio de
// água não é).
const SHALLOW_FOAM_FALL: f32 = 1.5;
// A cobertura que a queda e a frente da lâmina põem por segundo.
const SHALLOW_FOAM_RATE: f32 = 3.0;
// A cobertura que a frente íngreme (a onda que arrebenta) põe por segundo: a frente passa por uma célula em menos de
// um décimo de segundo e tem de sair dela branca.
const SHALLOW_FOAM_BREAK: f32 = 12.0;
// O degrau da frente, em frações da profundidade, a partir do qual ela quebra (a taxa cheia com o dobro).
const SHALLOW_FOAM_JUMP: f32 = 0.25;
// A frente da lâmina: a velocidade (m/s) da água que avança sobre o seco a partir da qual a frente é branca, e a que dá
// a taxa cheia.
const SHALLOW_FOAM_FRONT: f32 = 0.6;
// O tempo (s) em que o chão que a água deixou perde o molhado (a 1/e).
const SHALLOW_SOAK_LIFE: f32 = 25.0;

// A largura (m) da franja molhada no chão seco ao lado da água.
const SHALLOW_SOAK_FRINGE: f32 = 1.0;

// O molhado do chão da célula `c` (zero fora do domínio).
fn shallow_foam_soak(c: vec2i) -> f32 {
    let n = shallow_size();
    if (c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y) { return 0.0; }
    return shallow_foam[shallow_index(c)].y;
}

// A célula `c` está no domínio e seca.
fn shallow_foam_dry(c: vec2i) -> bool {
    let n = shallow_size();
    if (c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y) { return false; }
    return shallow_in[shallow_index(c)].x <= shallow.dry;
}

// A superfície da célula `c`, ou a de `fallback` onde `c` está fora do domínio ou seca.
fn shallow_foam_level(c: vec2i, fallback: f32) -> f32 {
    let n = shallow_size();
    if (c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y) { return fallback; }
    let i = shallow_index(c);
    if (shallow_in[i].x <= shallow.dry) { return fallback; }
    return shallow_ground[i].x + shallow_in[i].x;
}

// A cobertura da célula `c` (zero fora do domínio).
fn shallow_foam_at(c: vec2i) -> f32 {
    let n = shallow_size();
    if (c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y) { return 0.0; }
    return shallow_foam[shallow_index(c)].x;
}

// A vizinha `b` despeja em queda livre na célula de superfície `level`: molhada, com o chão acima dessa superfície.
fn shallow_foam_falls(b: vec2i, level: f32) -> bool {
    let n = shallow_size();
    if (b.x < 0 || b.y < 0 || b.x >= n.x || b.y >= n.y) { return false; }
    let i = shallow_index(b);
    return shallow_in[i].x > shallow.dry && shallow_ground[i].x > level + SHALLOW_FOAM_FALL * shallow.cell;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_foam_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    let i = u32(at.z);
    let c = at.xy;
    let here = shallow_in[i];
    let dt = shallow.step * f32(shallow.steps);
    if (here.x <= shallow.dry) {
        // O molhado do chão seco cai devagar; e a água sobe pelos poros do chão ao lado do molhado (a franja: o molhado
        // das vizinhas menos um degrau por célula) — a borda da areia molhada não fica no desenho das células.
        let beside = max(max(shallow_foam_soak(c + vec2i(1, 0)), shallow_foam_soak(c - vec2i(1, 0))),
            max(shallow_foam_soak(c + vec2i(0, 1)), shallow_foam_soak(c - vec2i(0, 1))));
        let fringe = beside - shallow.cell / SHALLOW_SOAK_FRINGE;
        shallow_out[i] = vec4f(0.0, max(shallow_foam[i].y * exp(-dt / SHALLOW_SOAK_LIFE), fringe), 0.0, 0.0);
        return;
    }
    // De onde a água veio: a velocidade no centro da célula, um quadro para trás.
    let v = 0.5 * vec2f(here.y + shallow_u(c + vec2i(1, 0)), here.z + shallow_w(c + vec2i(0, 1)));
    let origin = vec2f(c) - v * dt / shallow.cell;
    let base = vec2i(floor(origin));
    let f = origin - vec2f(base);
    var foam = mix(mix(shallow_foam_at(base), shallow_foam_at(base + vec2i(1, 0)), f.x),
        mix(shallow_foam_at(base + vec2i(0, 1)), shallow_foam_at(base + vec2i(1, 1)), f.x), f.y);
    foam *= exp(-dt / SHALLOW_FOAM_LIFE);
    // A quebra: a inclinação da superfície.
    let level = shallow_ground[i].x + here.x;
    let slope = 0.5 * vec2f(shallow_foam_level(c + vec2i(1, 0), level) - shallow_foam_level(c - vec2i(1, 0), level),
        shallow_foam_level(c + vec2i(0, 1), level) - shallow_foam_level(c - vec2i(0, 1), level)) / shallow.cell;
    // Só quebra a frente alta para a água em que anda: o degrau de duas células acima de um quarto da profundidade (o
    // ressalto fraco, de água funda, é ondulado e não prende ar — sem isto toda frente das águas rasas saía branca,
    // e o mar raso inteiro com ela).
    let jump = 2.0 * shallow.cell * length(slope) / max(here.x, shallow.dry);
    foam += SHALLOW_FOAM_BREAK * dt * clamp((length(slope) - SHALLOW_FOAM_STEEP) / SHALLOW_FOAM_STEEP, 0.0, 1.0)
        * smoothstep(SHALLOW_FOAM_JUMP, 2.0 * SHALLOW_FOAM_JUMP, jump);
    // A base da queda, e a borda dela (a célula que despeja numa vizinha de superfície abaixo do chão dela): a lâmina
    // da queda, entre as duas, sai branca.
    let bed = shallow_ground[i].x - SHALLOW_FOAM_FALL * shallow.cell;
    if (shallow_foam_falls(c + vec2i(1, 0), level) || shallow_foam_falls(c - vec2i(1, 0), level)
        || shallow_foam_falls(c + vec2i(0, 1), level) || shallow_foam_falls(c - vec2i(0, 1), level)
        || shallow_foam_level(c + vec2i(1, 0), level) < bed || shallow_foam_level(c - vec2i(1, 0), level) < bed
        || shallow_foam_level(c + vec2i(0, 1), level) < bed || shallow_foam_level(c - vec2i(0, 1), level) < bed) {
        foam += SHALLOW_FOAM_RATE * dt;
    }
    // A frente da lâmina: a água que avança sobre uma vizinha seca.
    let east = shallow_u(c + vec2i(1, 0));
    let north = shallow_w(c + vec2i(0, 1));
    var front = 0.0;
    if (shallow_foam_dry(c + vec2i(1, 0))) { front = max(front, east); }
    if (shallow_foam_dry(c - vec2i(1, 0))) { front = max(front, -here.y); }
    if (shallow_foam_dry(c + vec2i(0, 1))) { front = max(front, north); }
    if (shallow_foam_dry(c - vec2i(0, 1))) { front = max(front, -here.z); }
    foam += SHALLOW_FOAM_RATE * dt * clamp((front - SHALLOW_FOAM_FRONT) / SHALLOW_FOAM_FRONT, 0.0, 1.0);
    shallow_out[i] = vec4f(clamp(foam, 0.0, 1.0), 1.0, 0.0, 0.0);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_foam_swap_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = shallow_cell(gid, nwg);
    if (at.z < 0) { return; }
    let i = u32(at.z);
    // Para quem só lê a linha da água (o molhado da margem no desenho): o nível da célula (−3·10³⁸ na seca) em z e o
    // quadrado da velocidade em w — um buffer só no estágio que desenha.
    let here = shallow_in[i];
    let v = 0.5 * vec2f(here.y + shallow_u(at.xy + vec2i(1, 0)), here.z + shallow_w(at.xy + vec2i(0, 1)));
    shallow_foam[i].z = select(-3.0e38, shallow_ground[i].x + here.x, here.x > shallow.dry);
    shallow_foam[i].w = dot(v, v);
    let next = shallow_out[i];
    shallow_foam[i].y = next.y;
    // Na célula segurada a espuma é a que a água de partículas pôs.
    if (shallow_held[i].x > 0.0) { return; }
    shallow_foam[i].x = next.x;
}

