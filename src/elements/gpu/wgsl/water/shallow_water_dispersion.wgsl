// A dispersão e a quebra das águas rasas (spec 050, `ShallowWater.dispersion`). As águas rasas puras (Saint-Venant)
// levam toda onda à velocidade √(g h) e a fazem empinar até virar choque muito antes do ponto de quebra. Com o termo
// dispersivo de Boussinesq na forma de Madsen & Sørensen (1992; B = 1/15) a onda anda com a celeridade da dispersão
// linear (até k d ≈ 3) e mantém a forma até quebrar — crista aguda, cavado plano. As equações (P = d u, Q = d w os
// fluxos sobre a profundidade de repouso d; η a superfície acima do repouso):
//   P_t − (B + 1/3) d² (P_xxt + Q_xzt) − d d_x (P_xt / 3 + Q_zt / 6) − d d_z Q_xt / 6
//       = [águas rasas] + B g d³ (η_xxx + η_xzz) + B g d² (d_x (2 η_xx + η_zz) + d_z η_xz)
// e a simétrica em z. Como no Celeris (Tavakkol & Lynett, 2017), o lado esquerdo é um sistema tridiagonal por linha
// (para P) e por coluna (para Q): aqui, resolvido pelo algoritmo de Thomas — uma invocação por linha, as linhas em
// paralelo, o laço limitado pela largura do domínio. Os termos cruzados (Q na equação de P) usam, na linha, a variação
// de Q do passo anterior e, na coluna, a de P deste passo.
//
// Depois dos três programas do passo (`shallow_water.wgsl`: o transporte, a profundidade, a superfície — esta gravando
// num intermediário, `shallow_in` aqui), quatro programas:
//   - `shallow_mark_main` (por célula): a marca de quebra, o rolo e a profundidade de repouso das células calmas.
//   - `shallow_disperse_faces_main` (por célula): as faces dispersivas.
//   - `shallow_disperse_x_rows_main` (por célula) e `shallow_disperse_x_main` (por linha): os coeficientes e a solução
//     do sistema das faces oeste; `shallow_disperse_z_rows_main` e `shallow_disperse_z_main` (por coluna), os das
//     faces sul.
//   - `shallow_disperse_finish_main` (por célula): o estado novo e o registro da quebra.
//
// A QUEBRA HÍBRIDA (Tonelli & Petti, 2009; Bacigaluppi, Ricchiuto & Bonneton, 2019): a frente que passa de 30° de
// inclinação, ou a superfície que sobe mais depressa que 0,6 √(g h), com o Froude do ressalto acima de 1,3, quebra — ali
// e em volta (até 3,6 vezes o degrau: o rolo de 2,9 (H2 − H1), com folga) a dispersão sai e as águas rasas fazem da
// frente um ressalto, que dissipa a energia como a onda quebrada. O ressalto fraco (Froude < 1,3: H2 / H1 < 1,4) volta
// a ser dispersivo (o ressalto ondulado). O registro da quebra por célula (`shallow_surf`):
//   mark = (o alcance da quebra em m — a marca: > 0 dentro da zona quebrada —, o degrau H2 − H1 da frente da zona, a
//           espessura do rolo sobre a superfície, a potência dissipada na célula em W)
//   lag  = (a variação de u e de w do último passo nas faces da célula, —, —)
// O ROLO: a frente de um ressalto de verdade não é uma parede — carrega um rolo de ar e água de comprimento
// 2,9 (H2 − H1), com a face a ~30° no alto caindo a ~10° no pé. A espessura dele sobre a superfície calculada sai do
// perfil que desce da crista com a inclinação tan 10° + (tan 30° − tan 10°) · (a altura que falta / o degrau) — o
// comprimento dá 2,96 (H2 − H1).
// Requer: WORKGROUP_SIZE, shallow (os parâmetros), shallow_in (o estado explícito do passo), shallow_out (o estado: o
// do começo do passo na leitura), shallow_ground, shallow_held, shallow_marks, shallow_tri, shallow_delta,
// shallow_surf.

// O coeficiente de Madsen & Sørensen.
const DISPERSE_B: f32 = 0.06666667;
// tan 30° e tan 10°.
const DISPERSE_STEEP: f32 = 0.57735;
const DISPERSE_TOE: f32 = 0.17633;
// A subida da superfície, em frações de √(g h), que começa a quebra.
const DISPERSE_RISE: f32 = 0.6;
// H2 / H1 do ressalto de Froude 1,3: (√(1 + 8 Fr²) − 1) / 2.
const DISPERSE_JUMP: f32 = 1.40496;
// O alcance da zona quebrada em volta da frente, em degraus (metade do rolo numérico de 2,5 × 2,9 degraus).
const DISPERSE_REACH: f32 = 3.6;
// As células ao longo da inclinação em que se mede o ressalto.
const DISPERSE_SPAN: i32 = 4;
// A menor profundidade (m) à frente do ressalto na razão H2 / H1.
const DISPERSE_SHOAL: f32 = 0.02;
// A densidade da água (kg/m³) na potência dissipada.
const DISPERSE_DENSITY: f32 = 1000.0;

fn disperse_size() -> vec2i {
    return vec2i(i32(shallow.width), i32(shallow.height));
}

// O índice da célula `c`, presa ao domínio (a parede espelha a vizinha).
fn disperse_index(c: vec2i) -> u32 {
    let q = clamp(c, vec2i(0), disperse_size() - vec2i(1));
    return u32(q.y) * shallow.width + u32(q.x);
}

fn disperse_inside(c: vec2i) -> bool {
    let n = disperse_size();
    return c.x >= 0 && c.y >= 0 && c.x < n.x && c.y < n.y;
}

// A superfície da célula `c`, ou `fallback` onde está fora do domínio ou seca.
fn disperse_level(c: vec2i, fallback: f32) -> f32 {
    if (!disperse_inside(c)) { return fallback; }
    let i = disperse_index(c);
    let h = shallow_in[i].x;
    if (h <= shallow.dry) { return fallback; }
    return shallow_ground[i].x + h;
}

// A profundidade da célula `c` (a da célula da borda fora do domínio).
fn disperse_depth(c: vec2i) -> f32 {
    return shallow_in[disperse_index(c)].x;
}

// O alcance da quebra da célula `c` no passo anterior (zero fora do domínio).
fn disperse_reach(c: vec2i) -> vec2f {
    if (!disperse_inside(c)) { return vec2f(0.0); }
    return shallow_surf[disperse_index(c)].mark.xy;
}

// A superfície com o rolo da célula `c` no passo anterior (−3·10³⁸ fora do domínio e no seco).
fn disperse_rolled(c: vec2i) -> f32 {
    if (!disperse_inside(c)) { return -3.0e38; }
    let i = disperse_index(c);
    let h = shallow_in[i].x;
    if (h <= shallow.dry) { return -3.0e38; }
    return shallow_ground[i].x + h + shallow_surf[i].mark.z;
}

fn disperse_cell(gid: vec3u, nwg: vec3u) -> vec3i {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (i >= shallow.width * shallow.height) { return vec3i(0, 0, -1); }
    return vec3i(i32(i % shallow.width), i32(i / shallow.width), i32(i));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_mark_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = disperse_cell(gid, nwg);
    if (at.z < 0) { return; }
    let i = u32(at.z);
    let c = at.xy;
    let h = shallow_in[i].x;
    let ground = shallow_ground[i];
    // A célula seca e a segurada pela água de partículas não quebram nem são dispersivas; a de nível imposto (a borda
    // aberta) não quebra, e as faces dela seguem as águas rasas (a marca em y).
    if (h <= shallow.dry || ground.z > -1.0e30 || shallow_held[i].x > 0.0) {
        let open = h > shallow.dry && ground.z > -1.0e30 && shallow_held[i].x <= 0.0;
        shallow_marks[3u * i] = vec4f(0.0);
        shallow_marks[3u * i + 1u] = vec4f(max(ground.w, 0.0), select(0.0, 1.0, open),
            select(0.0, 1.0, open && ground.w > shallow.dry), 0.0);
        return;
    }
    let level = ground.x + h;
    let east = disperse_level(c + vec2i(1, 0), level);
    let west = disperse_level(c - vec2i(1, 0), level);
    let north = disperse_level(c + vec2i(0, 1), level);
    let south = disperse_level(c - vec2i(0, 1), level);
    let grad = 0.5 * vec2f(east - west, north - south) / shallow.cell;
    let steep = max(length(grad), max(max(abs(east - level), abs(level - west)), max(abs(north - level), abs(level - south)))
        / shallow.cell);
    let rise = (h - shallow_out[i].x) / shallow.step;
    var reach = 0.0;
    var jump = 0.0;
    var power = 0.0;
    if (steep >= DISPERSE_STEEP || rise > DISPERSE_RISE * sqrt(shallow.gravity * h)) {
        // O ressalto: a maior profundidade do lado alto e a menor do lado baixo, ao longo da inclinação.
        let len = length(grad);
        let dir = select(vec2f(1.0, 0.0), grad / len, len > 1e-6);
        var high = h;
        var low = h;
        for (var s = 1; s <= DISPERSE_SPAN; s++) {
            let off = vec2i(round(dir * f32(s)));
            if (disperse_inside(c + off)) { high = max(high, disperse_depth(c + off)); }
            if (disperse_inside(c - off)) { low = min(low, disperse_depth(c - off)); }
        }
        low = max(low, DISPERSE_SHOAL);
        if (high >= DISPERSE_JUMP * low) {
            jump = high - low;
            reach = DISPERSE_REACH * jump;
            // A potência que o ressalto dissipa por metro de crista — ρ g c (H2 − H1)³ / (4 H2), com a celeridade do
            // ressalto c = √(g H2 (H1 + H2) / (2 H1)) —, vezes o lado da célula e a parte do degrau que cabe nela.
            let celerity = sqrt(shallow.gravity * high * (high + low) / (2.0 * low));
            power = DISPERSE_DENSITY * shallow.gravity * celerity * jump * jump * jump / (4.0 * high)
                * shallow.cell * min(1.0, steep * shallow.cell / jump);
        }
    }
    // A zona quebrada em volta da frente: o alcance das vizinhas menos a distância, com o degrau da frente dela.
    var around = vec2f(0.0);
    for (var dz = -1; dz <= 1; dz++) {
        for (var dx = -1; dx <= 1; dx++) {
            if (dx == 0 && dz == 0) { continue; }
            let r = disperse_reach(c + vec2i(dx, dz));
            let left = r.x - shallow.cell * length(vec2f(f32(dx), f32(dz)));
            if (left > around.x) { around = vec2f(left, r.y); }
        }
    }
    if (around.x > reach) {
        reach = around.x;
        jump = around.y;
    }
    // A profundidade de repouso (a inicial), e se a célula é calma (dispersiva): fora da zona quebrada, com repouso.
    let calm = select(1.0, 0.0, reach > 0.0 || ground.w <= shallow.dry);
    // O rolo: a superfície com ele desce da das vizinhas com a inclinação que cai de 30° a 10° conforme a altura que
    // falta até a água; fora da zona quebrada não há rolo.
    var roller = 0.0;
    if (reach > 0.0) {
        var crown = level;
        for (var dz = -1; dz <= 1; dz++) {
            for (var dx = -1; dx <= 1; dx++) {
                if (dx == 0 && dz == 0) { continue; }
                let beside = disperse_rolled(c + vec2i(dx, dz));
                let gap = beside - level;
                if (gap <= 0.0) { continue; }
                let slope = DISPERSE_TOE + (DISPERSE_STEEP - DISPERSE_TOE) * clamp(gap / max(jump, 1e-3), 0.0, 1.0);
                crown = max(crown, beside - slope * shallow.cell * length(vec2f(f32(dx), f32(dz))));
            }
        }
        // O rolo não passa do degrau da frente.
        roller = min(crown - level, jump);
    }
    shallow_marks[3u * i] = vec4f(reach, jump, roller, power);
    shallow_marks[3u * i + 1u] = vec4f(max(ground.w, 0.0), 0.0, calm, 0.0);
}

// A profundidade de repouso da célula `c`; as paredes espelham.
fn disperse_still(c: vec2i) -> f32 {
    return shallow_marks[3u * disperse_index(c) + 1u].x;
}

// A superfície acima do repouso na célula `c` (só vale na célula calma).
fn disperse_eta(c: vec2i) -> f32 {
    let i = disperse_index(c);
    return shallow_in[i].x - shallow_marks[3u * i + 1u].x;
}

// As células de `c − 2 e` a `c + e` e as vizinhas delas dos dois lados (`t`) são todas calmas.
fn disperse_calm(c: vec2i, e: vec2i, t: vec2i) -> bool {
    for (var k = -2; k <= 1; k++) {
        for (var s = -1; s <= 1; s++) {
            if (shallow_marks[3u * disperse_index(c + k * e + s * t) + 1u].z <= 0.0) { return false; }
        }
    }
    return true;
}

// A profundidade de repouso na face entre `c − e` e `c` (zero nas paredes e onde uma das células não tem repouso), e
// a mesma se a face é dispersiva — as células de que os termos dela dependem são todas calmas e nenhuma das duas é de
// nível imposto —, zero se não. A face que tivesse o lado implícito sem os termos da superfície (a vizinha de uma zona
// quebrada, da borda) seria instável.
fn disperse_face_depth(c: vec2i, e: vec2i, t: vec2i) -> vec2f {
    if (!disperse_inside(c) || !disperse_inside(c - e)) { return vec2f(0.0); }
    let a = shallow_marks[3u * disperse_index(c - e) + 1u];
    let b = shallow_marks[3u * disperse_index(c) + 1u];
    if (a.x <= 0.0 || b.x <= 0.0) { return vec2f(0.0); }
    let depth = 0.5 * (a.x + b.x);
    return vec2f(select(depth, 0.0, a.y > 0.0 || b.y > 0.0 || !disperse_calm(c, e, t)), depth);
}

// As profundidades de repouso das faces de cada célula (a oeste e a sul), para os programas das linhas: (a da face
// oeste se dispersiva, a da sul se dispersiva, a da oeste, a da sul).
@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_disperse_faces_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = disperse_cell(gid, nwg);
    if (at.z < 0) { return; }
    let x = disperse_face_depth(at.xy, vec2i(1, 0), vec2i(0, 1));
    let z = disperse_face_depth(at.xy, vec2i(0, 1), vec2i(1, 0));
    shallow_marks[3u * u32(at.z) + 2u] = vec4f(x.x, z.x, x.y, z.y);
}

// As faces da célula `c` (zero fora do domínio).
fn disperse_faces(c: vec2i) -> vec4f {
    if (!disperse_inside(c)) { return vec4f(0.0); }
    return shallow_marks[3u * disperse_index(c) + 2u];
}

// A variação do fluxo em z do passo anterior (d δw) na face sul da célula `c`; zero fora das faces do domínio.
fn disperse_flux_z(c: vec2i) -> f32 {
    let d = disperse_faces(c).w;
    if (d <= 0.0) { return 0.0; }
    return d * shallow_surf[disperse_index(c)].lag.y;
}

// A variação do fluxo em x deste passo (d δu) na face oeste da célula `c`.
fn disperse_flux_x(c: vec2i) -> f32 {
    let d = disperse_faces(c).z;
    if (d <= 0.0) { return 0.0; }
    return d * shallow_delta[2u * disperse_index(c)];
}

// Os coeficientes (a, b, c) e o lado direito da linha da face entre `c − e` e `c` (`e` o eixo da face, `t` o outro):
// `d` é a profundidade de repouso da face se ela é dispersiva; `before` e `after`, as das faces vizinhas na linha
// (dispersivas ou não: a variação do fluxo delas entra na desta); `given`, a variação da velocidade que os programas
// das águas rasas deram à face neste passo.
fn disperse_row(c: vec2i, e: vec2i, t: vec2i, d: f32, before: f32, after: f32, given: f32) -> vec4f {
    if (d <= 0.0) { return vec4f(0.0, 1.0, 0.0, given); }
    let cell = shallow.cell;
    let k = DISPERSE_B + 1.0 / 3.0;
    let along = (disperse_still(c) - disperse_still(c - e)) / cell;
    var right = given;
    {
        let e0 = disperse_eta(c - 2 * e);
        let e1 = disperse_eta(c - e);
        let e2 = disperse_eta(c);
        let e3 = disperse_eta(c + e);
        // As diferenças de η entre as duas células da face, nas linhas vizinhas.
        let up = disperse_eta(c + t) - disperse_eta(c - e + t);
        let down = disperse_eta(c - t) - disperse_eta(c - e - t);
        let third = (e3 - 3.0 * e2 + 3.0 * e1 - e0) + (up - 2.0 * (e2 - e1) + down);
        let second = 0.5 * (e3 - e2 - e1 + e0);
        let side = 0.5 * ((disperse_eta(c + t) - 2.0 * e2 + disperse_eta(c - t))
            + (disperse_eta(c - e + t) - 2.0 * e1 + disperse_eta(c - e - t)));
        let mixed = 0.5 * (up - down);
        let across = 0.25 * ((disperse_still(c + t) + disperse_still(c - e + t))
            - (disperse_still(c - t) + disperse_still(c - e - t))) / cell;
        right += shallow.step * DISPERSE_B * shallow.gravity
            * (d * d * third / (cell * cell * cell) + d * (along * (2.0 * second + side) + across * mixed) / (cell * cell));
    }
    return vec4f((along / (6.0 * cell) - k * d / (cell * cell)) * before, 1.0 + 2.0 * k * d * d / (cell * cell),
        (-along / (6.0 * cell) - k * d / (cell * cell)) * after, right);
}

// Os termos cruzados da face oeste da célula `c`: a variação do fluxo em z do passo anterior.
fn disperse_cross_x(c: vec2i, d: f32) -> f32 {
    if (d <= 0.0) { return 0.0; }
    let cell = shallow.cell;
    let k = DISPERSE_B + 1.0 / 3.0;
    let a = c - vec2i(1, 0);
    // A divergência em z nas duas células da face, e o fluxo no centro delas.
    let div_a = disperse_flux_z(a + vec2i(0, 1)) - disperse_flux_z(a);
    let div_b = disperse_flux_z(c + vec2i(0, 1)) - disperse_flux_z(c);
    let mid_a = 0.5 * (disperse_flux_z(a + vec2i(0, 1)) + disperse_flux_z(a));
    let mid_b = 0.5 * (disperse_flux_z(c + vec2i(0, 1)) + disperse_flux_z(c));
    let along = (disperse_still(c) - disperse_still(a)) / cell;
    let across = 0.25 * ((disperse_still(c + vec2i(0, 1)) + disperse_still(a + vec2i(0, 1)))
        - (disperse_still(c - vec2i(0, 1)) + disperse_still(a - vec2i(0, 1)))) / cell;
    return k * d * (div_b - div_a) / (cell * cell)
        + (along * 0.5 * (div_a + div_b) + across * (mid_b - mid_a)) / (6.0 * cell);
}

// Os termos cruzados da face sul da célula `c`: a variação do fluxo em x deste passo.
fn disperse_cross_z(c: vec2i, d: f32) -> f32 {
    if (d <= 0.0) { return 0.0; }
    let cell = shallow.cell;
    let k = DISPERSE_B + 1.0 / 3.0;
    let a = c - vec2i(0, 1);
    let div_a = disperse_flux_x(a + vec2i(1, 0)) - disperse_flux_x(a);
    let div_b = disperse_flux_x(c + vec2i(1, 0)) - disperse_flux_x(c);
    let mid_a = 0.5 * (disperse_flux_x(a + vec2i(1, 0)) + disperse_flux_x(a));
    let mid_b = 0.5 * (disperse_flux_x(c + vec2i(1, 0)) + disperse_flux_x(c));
    let along = (disperse_still(c) - disperse_still(a)) / cell;
    let across = 0.25 * ((disperse_still(c + vec2i(1, 0)) + disperse_still(a + vec2i(1, 0)))
        - (disperse_still(c - vec2i(1, 0)) + disperse_still(a - vec2i(1, 0)))) / cell;
    return k * d * (div_b - div_a) / (cell * cell)
        + (along * 0.5 * (div_a + div_b) + across * (mid_b - mid_a)) / (6.0 * cell);
}

// Os coeficientes da linha de cada face oeste (`shallow_tri`, quatro por célula: a, b, c e o lado direito), em paralelo.
@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_disperse_x_rows_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = disperse_cell(gid, nwg);
    if (at.z < 0) { return; }
    let k = u32(at.z);
    let c = at.xy;
    var row = vec4f(0.0, 1.0, 0.0, 0.0);
    if (c.x >= 1) {
        let d = disperse_faces(c).x;
        row = disperse_row(c, vec2i(1, 0), vec2i(0, 1), d, disperse_faces(c - vec2i(1, 0)).z,
            disperse_faces(c + vec2i(1, 0)).z, shallow_in[k].y - shallow_out[k].y);
        row.w += disperse_cross_x(c, d);
    }
    shallow_tri[4u * k] = row.x;
    shallow_tri[4u * k + 1u] = row.y;
    shallow_tri[4u * k + 2u] = row.z;
    shallow_tri[4u * k + 3u] = row.w;
}

// Os coeficientes da linha de cada face sul.
@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_disperse_z_rows_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = disperse_cell(gid, nwg);
    if (at.z < 0) { return; }
    let k = u32(at.z);
    let c = at.xy;
    var row = vec4f(0.0, 1.0, 0.0, 0.0);
    if (c.y >= 1) {
        let d = disperse_faces(c).y;
        row = disperse_row(c, vec2i(0, 1), vec2i(1, 0), d, disperse_faces(c - vec2i(0, 1)).w,
            disperse_faces(c + vec2i(0, 1)).w, shallow_in[k].z - shallow_out[k].z);
        row.w += disperse_cross_z(c, d);
    }
    shallow_tri[4u * k] = row.x;
    shallow_tri[4u * k + 1u] = row.y;
    shallow_tri[4u * k + 2u] = row.z;
    shallow_tri[4u * k + 3u] = row.w;
}

// O sistema tridiagonal das células de `first` em passos de `stride` (`count` delas), pelo algoritmo de Thomas: a ida
// deixa no lugar os coeficientes reduzidos, a volta grava a solução em `shallow_delta` (na componente `part`).
fn disperse_solve(first: u32, stride: u32, count: u32, part: u32) {
    var reduced = vec2f(0.0);
    for (var n = 0u; n < count; n++) {
        let k = first + n * stride;
        let lower = shallow_tri[4u * k];
        let pivot = shallow_tri[4u * k + 1u] - lower * reduced.x;
        reduced = vec2f(shallow_tri[4u * k + 2u], shallow_tri[4u * k + 3u] - lower * reduced.y) / pivot;
        shallow_tri[4u * k + 2u] = reduced.x;
        shallow_tri[4u * k + 3u] = reduced.y;
    }
    var solved = 0.0;
    for (var n = count; n > 0u; n--) {
        let k = first + (n - 1u) * stride;
        solved = shallow_tri[4u * k + 3u] - shallow_tri[4u * k + 2u] * solved;
        shallow_delta[2u * k + part] = solved;
    }
}

// Uma linha do domínio (uma invocação): a variação de u nas faces oeste das células dela.
@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_disperse_x_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let j = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (j >= shallow.height) { return; }
    disperse_solve(j * shallow.width, 1u, shallow.width, 0u);
}

// Uma coluna do domínio: a variação de w nas faces sul das células dela.
@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_disperse_z_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid.x + gid.y * nwg.x * WORKGROUP_SIZE;
    if (i >= shallow.width) { return; }
    disperse_solve(i, shallow.width, shallow.height, 1u);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_disperse_finish_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = disperse_cell(gid, nwg);
    if (at.z < 0) { return; }
    let i = u32(at.z);
    let next = shallow_in[i];
    let before = shallow_out[i];
    let delta = vec2f(shallow_delta[2u * i], shallow_delta[2u * i + 1u]);
    let limit = 0.5 * shallow.cell / shallow.step;
    shallow_out[i] = vec4f(next.x, clamp(before.y + delta.x, -limit, limit), clamp(before.z + delta.y, -limit, limit),
        next.w);
    shallow_surf[i].mark = shallow_marks[3u * i];
    shallow_surf[i].lag = vec4f(delta, 0.0, 0.0);
}

// A semente: o registro da quebra zerado.
@compute @workgroup_size(WORKGROUP_SIZE)
fn shallow_disperse_seed_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let at = disperse_cell(gid, nwg);
    if (at.z < 0) { return; }
    shallow_surf[u32(at.z)].mark = vec4f(0.0);
    shallow_surf[u32(at.z)].lag = vec4f(0.0);
}
