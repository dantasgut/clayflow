// O solve elástico do FEM (spec 016, P1): Neo-Hookeano estável por restrições (Macklin e Müller 2021, "A
// Constraint-based Formulation of Stable Neo-Hookean Materials") em XPBD de passos pequenos. Cada tetraedro tem duas
// restrições: a desviadora C_D = ‖F‖_F, de complacência 1/(μ·V), e a hidrostática C_H = det(F) − (1 + μ/λ), de
// complacência 1/(λ·V) — o repouso (F = I) é o mínimo da soma. O gradiente de deformação é F = Σ (pⱼ₊₁ − p₀) ⊗ qⱼ, com
// qⱼ as linhas de D_m⁻¹ guardadas no elemento; ∂C/∂pⱼ₊₁ = (∂C/∂F)·qⱼ e o do nó 0 é menos a soma dos outros.
// Os tetraedros de um corpo vêm ordenados por cor (os da mesma cor não compartilham nó) e cada corpo é resolvido por um
// grupo de trabalho (um grupo por registro `FEMBody`): as invocações dividem os elementos da cor corrente e uma barreira
// separa as cores (Gauss-Seidel por cor) — um despacho por substep, com as passadas que o corpo pede (C28: uma no corpo mole; no rígido para o tamanho dos elementos, até a onda elástica
// atravessar no máximo um quarto de elemento por passada, com os multiplicadores acumulados entre elas).
// Requer: WORKGROUP_SIZE, fem_params, nodes, live, fem_elements, fem_bodies, pool_live, step_clock, body_sleeping,
// mpm_material, fem (o gradiente de deformação e a energia do elemento).

/** Invocações do grupo de um corpo (o máximo portátil por grupo): mais invocações dividem cada cor. */
const FEM_BODY_THREADS: u32 = 256u;
/** Teto das cores de um corpo (`FEM_MAX_COLORS` da CPU) e das rodadas de elementos por invocação (orçamento dos laços). */
const FEM_COLOR_LIMIT: u32 = 63u;
const FEM_ELEMENT_ROUNDS: u32 = 4096u;
/** Teto das passadas do solve por subpasso (C28; o orçamento do laço): o corpo que pede mais fica mais mole. */
const FEM_PASS_LIMIT: u32 = 32u;

var<workgroup> fem_body_first: u32;
var<workgroup> fem_body_elements: u32;
var<workgroup> fem_body_colors: u32;
var<workgroup> fem_body_passes: u32;
/** Início de cada cor nos elementos do corpo (ordenados por cor na criação); a última, o fim. */
var<workgroup> fem_color_start: array<u32, 64>;

/** Resolve as duas restrições do elemento `e` (vivo, entre nós vivos). */
fn fem_solve_element(e: u32, dt2: f32, first_pass: bool, coupled: bool) {
    let el = fem_elements[e];
    if (!pool_live(fem_element_live[e >> 5u], e)) { return; }
    let volume = el.q0.w;
    let mu = el.q1.w;
    let lambda = el.q2.w;
    if (!(volume > 0.0) || !(mu > 0.0) || !(lambda > 0.0)) { return; }
    // O elemento caído (spec 045, T090) não é mais resolvido.
    if (bond_broken(el.break_strain)) { return; }
    if (!pool_live(live[el.i0 >> 5u], el.i0) || !pool_live(live[el.i1 >> 5u], el.i1)
        || !pool_live(live[el.i2 >> 5u], el.i2) || !pool_live(live[el.i3 >> 5u], el.i3)) { return; }
    let w0 = nodes[el.i0].pos.w;
    let w1 = nodes[el.i1].pos.w;
    let w2 = nodes[el.i2].pos.w;
    let w3 = nodes[el.i3].pos.w;
    if (w0 + w1 + w2 + w3 <= 0.0) { return; }
    var p0 = nodes[el.i0].pred.xyz;
    var p1 = nodes[el.i1].pred.xyz;
    var p2 = nodes[el.i2].pred.xyz;
    var p3 = nodes[el.i3].pred.xyz;
    let q0 = el.q0.xyz;
    let q1 = el.q1.xyz;
    let q2 = el.q2.xyz;

    if (coupled) {
        // As duas restrições juntas (C28; Macklin e Müller 2021, a solução acoplada): a desviadora C_D = ‖F‖_F (∂C/∂F =
        // F/‖F‖) e a hidrostática C_H = det(F) − (1 + μ/λ) (∂det/∂F = a matriz dos cofatores, que vale também com o elemento
        // invertido), no mesmo ponto. O passo de λ sai do sistema 2 × 2 [w_DD + α_D, w_DH; w_DH, w_HH + α_H] Δλ = −C, com
        // w_XY = Σ wⱼ ∇C_X·∇C_Y: com as complacências pequenas perto da massa generalizada (E/(ρ h²) alto), projetar uma
        // depois da outra passava do ponto, e o corpo rígido crescia na entrada antes de assentar.
        let f = fem_deformation(p0, p1, p2, p3, q0, q1, q2);
        let r = sqrt(dot(f[0], f[0]) + dot(f[1], f[1]) + dot(f[2], f[2]));
        let cof = mat3x3f(cross(f[1], f[2]), cross(f[2], f[0]), cross(f[0], f[1]));
        let j = dot(f[0], cof[0]);
        let fd = f * (1.0 / max(r, 1.0e-9));
        let d1 = fd * q0;
        let d2 = fd * q1;
        let d3 = fd * q2;
        let d0 = -(d1 + d2 + d3);
        let h1 = cof * q0;
        let h2 = cof * q1;
        let h3 = cof * q2;
        let h0 = -(h1 + h2 + h3);
        let alpha_d = 1.0 / (mu * volume * dt2);
        let alpha_h = 1.0 / (lambda * volume * dt2);
        let dd = w0 * dot(d0, d0) + w1 * dot(d1, d1) + w2 * dot(d2, d2) + w3 * dot(d3, d3);
        let hh = w0 * dot(h0, h0) + w1 * dot(h1, h1) + w2 * dot(h2, h2) + w3 * dot(h3, h3);
        let dh = w0 * dot(d0, h0) + w1 * dot(d1, h1) + w2 * dot(d2, h2) + w3 * dot(d3, h3);
        // Sem a desviadora (F nula), só a hidrostática.
        let c_d = select(0.0, r, r > 1.0e-9);
        let a = dd + alpha_d;
        let b = select(0.0, dh, r > 1.0e-9);
        let d = hh + alpha_h;
        let det = a * d - b * b;
        if (abs(det) > 1.0e-30) {
            // Os multiplicadores acumulados nas passadas anteriores deste subpasso (a primeira parte de zero): o lado
            // direito é −(C + α λ).
            let l_d = select(el.lambda_d, 0.0, first_pass);
            let l_h = select(el.lambda_h, 0.0, first_pass);
            let r_d = c_d + alpha_d * l_d;
            let r_h = j - 1.0 - mu / lambda + alpha_h * l_h;
            let dl_d = (-r_d * d + r_h * b) / det;
            let dl_h = (-r_h * a + r_d * b) / det;
            fem_elements[e].lambda_d = l_d + dl_d;
            fem_elements[e].lambda_h = l_h + dl_h;
            p0 += w0 * (dl_d * d0 + dl_h * h0);
            p1 += w1 * (dl_d * d1 + dl_h * h1);
            p2 += w2 * (dl_d * d2 + dl_h * h2);
            p3 += w3 * (dl_d * d3 + dl_h * h3);
        }
    } else {
        // O corpo mole (uma passada por subpasso): as duas restrições uma depois da outra. (Resolvidas juntas, o cubo mole
        // ficava mais firme no impacto, e os nós de um cubo FEM atravessavam a face do outro, de onde o contato não os traz
        // de volta: `softSurface`, `cubos`.)
        // A desviadora: C = ‖F‖_F; ∂C/∂F = F/‖F‖.
        {
            let f = fem_deformation(p0, p1, p2, p3, q0, q1, q2);
            let r = sqrt(dot(f[0], f[0]) + dot(f[1], f[1]) + dot(f[2], f[2]));
            if (r > 1.0e-9) {
                let g1 = (f * q0) / r;
                let g2 = (f * q1) / r;
                let g3 = (f * q2) / r;
                let g0 = -(g1 + g2 + g3);
                let w = w0 * dot(g0, g0) + w1 * dot(g1, g1) + w2 * dot(g2, g2) + w3 * dot(g3, g3);
                let alpha = 1.0 / (mu * volume * dt2);
                let l = select(el.lambda_d, 0.0, first_pass);
                let dl = (-r - alpha * l) / max(w + alpha, 1.0e-20);
                fem_elements[e].lambda_d = l + dl;
                p0 += w0 * dl * g0;
                p1 += w1 * dl * g1;
                p2 += w2 * dl * g2;
                p3 += w3 * dl * g3;
            }
        }
        // A hidrostática: C = det(F) − (1 + μ/λ); ∂det/∂F = a matriz dos cofatores (vale também com o elemento invertido).
        {
            let f = fem_deformation(p0, p1, p2, p3, q0, q1, q2);
            let c = mat3x3f(cross(f[1], f[2]), cross(f[2], f[0]), cross(f[0], f[1]));
            let j = dot(f[0], c[0]);
            let g1 = c * q0;
            let g2 = c * q1;
            let g3 = c * q2;
            let g0 = -(g1 + g2 + g3);
            let w = w0 * dot(g0, g0) + w1 * dot(g1, g1) + w2 * dot(g2, g2) + w3 * dot(g3, g3);
            let alpha = 1.0 / (lambda * volume * dt2);
            let l = select(el.lambda_h, 0.0, first_pass);
            let dl = (-(j - 1.0 - mu / lambda) - alpha * l) / max(w + alpha, 1.0e-20);
            fem_elements[e].lambda_h = l + dl;
            p0 += w0 * dl * g0;
            p1 += w1 * dl * g1;
            p2 += w2 * dl * g2;
            p3 += w3 * dl * g3;
        }
    }
    nodes[el.i0].pred = vec4f(p0, nodes[el.i0].pred.w);
    nodes[el.i1].pred = vec4f(p1, nodes[el.i1].pred.w);
    nodes[el.i2].pred = vec4f(p2, nodes[el.i2].pred.w);
    nodes[el.i3].pred = vec4f(p3, nodes[el.i3].pred.w);
}

/**
 * O retorno ao limite de escoamento do elemento `e` no fim do passo (spec 045, T082): von Mises com endurecimento
 * linear sobre a deformação de Hencky (`mpm_plastic_return`, o mesmo do MPM) do gradiente atual. O escoamento move a
 * forma de repouso: a inversa de repouso passa a D_m⁻¹ F⁻¹ Fₑ, com Fₑ o gradiente elástico projetado — o elemento
 * descarregado fica na forma nova. O fluxo é isocórico (o volume de repouso fica). Só o elemento escreve nele mesmo.
 */
fn fem_plastic_element(e: u32) {
    let el = fem_elements[e];
    if (!(el.yield_stress > 0.0) || !pool_live(fem_element_live[e >> 5u], e)) { return; }
    if (!pool_live(live[el.i0 >> 5u], el.i0) || !pool_live(live[el.i1 >> 5u], el.i1)
        || !pool_live(live[el.i2 >> 5u], el.i2) || !pool_live(live[el.i3 >> 5u], el.i3)) { return; }
    let q0 = el.q0.xyz;
    let q1 = el.q1.xyz;
    let q2 = el.q2.xyz;
    let f = fem_deformation(
        nodes[el.i0].pred.xyz, nodes[el.i1].pred.xyz, nodes[el.i2].pred.xyz, nodes[el.i3].pred.xyz, q0, q1, q2,
    );
    // Perto da inversão o retorno não tem sentido (a SVD de F com J ≤ 0): o elemento segue elástico neste substep.
    if (mat3_det(f) < FEM_PLASTIC_MIN_J) { return; }
    let r = mpm_plastic_return(
        f, MPM_LAW_MISES, el.q1.w, el.q2.w, el.yield_stress, el.hardening, 0.0, el.plastic_strain,
    );
    if (r.state == el.plastic_strain) { return; }
    // Q = D_m⁻¹ tem as linhas q₀, q₁, q₂ (as colunas dela, as componentes); a nova, Q F⁻¹ Fₑ, devolvida pelas linhas.
    let q = mat3x3f(vec3f(q0.x, q1.x, q2.x), vec3f(q0.y, q1.y, q2.y), vec3f(q0.z, q1.z, q2.z));
    let n = q * mat3_inverse(f) * r.f;
    fem_elements[e].q0 = vec4f(n[0].x, n[1].x, n[2].x, el.q0.w);
    fem_elements[e].q1 = vec4f(n[0].y, n[1].y, n[2].y, el.q1.w);
    fem_elements[e].q2 = vec4f(n[0].z, n[1].z, n[2].z, el.q2.w);
    fem_elements[e].plastic_strain = r.state;
    fem_elements[e].dissipated = el.dissipated + r.dissipated;
}

/** O menor det F em que o elemento escoa. */
const FEM_PLASTIC_MIN_J: f32 = 0.05;

/** Os tetraedros do corpo de cada grupo (um grupo por registro `FEMBody`), uma cor depois da outra. */
@compute @workgroup_size(256)
fn fem_solve_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let dt = time_substep_dt(fem_params.substeps);
    let dt2 = dt * dt;
    // Índice linear (Dispatcher.invocations: os grupos em x/y); o grupo é o corpo.
    let body = (gid3.x + gid3.y * nwg.x * 256u) / FEM_BODY_THREADS;
    if (lid == 0u) {
        let b = fem_bodies[min(body, arrayLength(&fem_bodies) - 1u)];
        // O corpo que dorme (spec 045, T047) não é resolvido: o registro dele pelo primeiro nó do primeiro elemento.
        let head = fem_elements[min(b.first_element, arrayLength(&fem_elements) - 1u)].i0;
        let solving = body < arrayLength(&fem_bodies) && pool_live(fem_body_live[body >> 5u], body)
            && b.element_count > 0u && dt2 > 0.0
            && !body_sleeping(u32(nodes[min(head, arrayLength(&nodes) - 1u)].block.w));
        fem_body_first = b.first_element;
        fem_body_elements = select(0u, b.element_count, solving);
        fem_body_colors = select(0u, min(b.colors, FEM_COLOR_LIMIT), solving);
        // As passadas do corpo rígido para o tamanho dos elementos dele (C28): a onda elástica atravessa no máximo um
        // quarto de elemento por passada (`stable_dt`; 0, uma passada).
        fem_body_passes = select(
            1u, clamp(u32(ceil(dt / max(b.stable_dt, 1.0e-9) - 1.0e-4)), 1u, FEM_PASS_LIMIT), b.stable_dt > 0.0,
        );
    }
    // Uniformes no grupo (as barreiras do laço pedem o mesmo caminho em todas as invocações).
    let elements = workgroupUniformLoad(&fem_body_elements);
    let colors = workgroupUniformLoad(&fem_body_colors);
    let passes = workgroupUniformLoad(&fem_body_passes);
    let first = workgroupUniformLoad(&fem_body_first);
    // Os trechos das cores: onde a cor muda nos elementos ordenados.
    if (lid == 0u) { fem_color_start[colors] = elements; }
    for (var t = 0u; t < FEM_ELEMENT_ROUNDS; t++) {
        let k = lid + t * FEM_BODY_THREADS;
        if (k >= elements) { break; }
        let c = fem_elements[first + k].color;
        let prev = fem_elements[first + max(k, 1u) - 1u].color;
        if (color_begins(k, c, prev, FEM_COLOR_LIMIT)) { fem_color_start[c] = k; }
    }
    workgroupBarrier();
    for (var round = 0u; round < FEM_PASS_LIMIT; round++) {
        if (round >= passes) { break; }
        for (var color = 0u; color < FEM_COLOR_LIMIT; color++) {
            if (color >= colors) { break; }
            let begin = fem_color_start[color];
            let end = fem_color_start[color + 1u];
            for (var t = 0u; t < FEM_ELEMENT_ROUNDS; t++) {
                let k = begin + lid + t * FEM_BODY_THREADS;
                if (k >= end) { break; }
                fem_solve_element(first + k, dt2, round == 0u, passes > 1u);
            }
            // A cor seguinte vê as posições desta (Gauss-Seidel por cor).
            storageBarrier();
            workgroupBarrier();
        }
    }
}

/**
 * A ruptura do elemento `e` no fim do passo (spec 045, T090): o maior estiramento principal do gradiente de deformação
 * além de 1 + `break_strain` derruba o elemento, com a energia elástica que ele tinha (a do solve: V·(μ/2·(tr FᵀF − 3)
 * + λ/2·((det F − 1 − μ/λ)² − (μ/λ)²))). Devolve se o elemento caiu.
 */
fn fem_break_element(e: u32) -> bool {
    let el = fem_elements[e];
    if (!(el.break_strain > 0.0) || !pool_live(fem_element_live[e >> 5u], e)) { return false; }
    if (!pool_live(live[el.i0 >> 5u], el.i0) || !pool_live(live[el.i1 >> 5u], el.i1)
        || !pool_live(live[el.i2 >> 5u], el.i2) || !pool_live(live[el.i3 >> 5u], el.i3)) { return false; }
    let f = fem_deformation(
        nodes[el.i0].pred.xyz, nodes[el.i1].pred.xyz, nodes[el.i2].pred.xyz, nodes[el.i3].pred.xyz,
        el.q0.xyz, el.q1.xyz, el.q2.xyz,
    );
    let stretch = mpm_svd(f).s.x;
    if (stretch <= 1.0 + el.break_strain) { return false; }
    fem_elements[e].break_strain = BOND_BROKEN;
    // A energia no limite: a de agora escalada pelo quadrado da deformação (o excesso além do limite é movimento).
    let to_limit = el.break_strain / (stretch - 1.0);
    fem_elements[e].released = el.q0.w * fem_energy_density(f, el.q1.w, el.q2.w) * to_limit * to_limit;
    return true;
}

/**
 * O fim de cada passo dos tetraedros (spec 045, T082, T090), uma invocação por elemento, sobre as posições já resolvidas
 * pelos subpassos — no meio deles o XPBD ainda não convergiu: a ruptura e o escoamento do elemento.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn fem_element_end_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let e = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (e >= arrayLength(&fem_elements)) { return; }
    let head = fem_elements[e].i0;
    if (head >= arrayLength(&nodes) || body_sleeping(u32(nodes[head].block.w))) { return; }
    if (bond_broken(fem_elements[e].break_strain) || fem_break_element(e)) { return; }
    fem_plastic_element(e);
}
