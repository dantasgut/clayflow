// A casca rígida pelo gradiente conjugado (C26): o corpo cujas dobradiças são mais rígidas que a inércia dos nós num
// subpasso (`SoftBodyRange.shell`, decidido na criação) tem as arestas e as dobradiças resolvidas juntas, no sistema do
// XPBD linearizado no estado previsto,
//   (J W Jᵀ + α̃) Δλ = −C,
// pelo gradiente conjugado com o pré-condicionador diagonal, num grupo de trabalho por corpo — em vez do Gauss-Seidel
// por cor, em que a correção atravessa a malha rígida um nó por iteração (a chapa de plástico de 2 mm engastada vergava
// 9× a viga). A haste resolveu o mesmo problema com o solver direto da cadeia (`torsion_solve.wgsl`); a malha não é
// cadeia. Uma linearização por subpasso, com até `SHELL_CG` iterações, partindo do multiplicador zero (na chapa do
// `mechanics`, com 32 a flecha fica a 2 % da convergida; uma segunda linearização não mudava a flecha e dobrava o custo;
// partir do multiplicador do subpasso anterior, sem convergir, guardava o erro de um subpasso para o outro e endurecia
// a chapa além do convergido).
// Cada restrição é lida e escrita sempre pela mesma invocação (k = lid + t·256): só a soma nas partículas e as
// reduções pedem barreira.
// O produto pela matriz: u = W Jᵀ p, somado nas partículas do corpo na memória do grupo, e (A p)ₖ = ∇Cₖ · u + α̃ₖ pₖ. A
// soma é atômica inteira, em ponto fixo, com a escala do maior termo possível — o maior w |∇C| vezes uma cota do maior
// |p| vezes `SHELL_DEGREE` — em 2³⁰ (a soma de ponto flutuante por troca e comparação custava o dobro do solve todo). A
// cota de |p|: o p inicial é z, e cada novo p = z + β p fica abaixo de max |z| + β max |p|.
// Os vetores do gradiente conjugado e os gradientes da linearização ficam no rascunho do corpo (`rod_scratch`,
// `SHELL_STRIDE` vetores por restrição a partir de `first_scratch`). As restrições do corpo: as arestas (k < arestas) e
// depois as dobradiças.
// Requer: bending_row/bending_tear (`bending_solve.wgsl`), as fases do XPBD (params, particles, live, constraints,
// constraint_live, xpbd_ranges, rod_scratch), body_sleeping, step_clock.

/** Invocações do grupo de um corpo. */
const SHELL_THREADS: u32 = 256u;
/** O teto das partículas de uma casca (a soma na memória do grupo: três palavras por partícula). */
const SHELL_MAX_PARTICLES: u32 = 1024u;
/** As iterações do gradiente conjugado por subpasso. */
const SHELL_CG: u32 = 32u;
/** O resíduo relativo (rᵀz contra o do começo) em que o gradiente conjugado para. */
const SHELL_TOLERANCE: f32 = 1e-10;
/**
 * Os vetores do rascunho por restrição: (x, r, p, A p), (a diagonal, z, vale, α̃) e os gradientes dos três primeiros
 * nós (o do quarto é menos a soma deles).
 */
const SHELL_STRIDE: u32 = 5u;
/** Rodadas de restrições e de partículas por invocação (orçamento dos laços). */
const SHELL_ROUNDS: u32 = 4096u;
/**
 * O teto das restrições que somam numa partícula, na escala do ponto fixo (a malha de triângulos: ~6 arestas e ~12
 * dobradiças por nó): a soma cabe em 2³⁰ com essa folga.
 */
const SHELL_DEGREE: f32 = 64.0;

var<workgroup> shell_u: array<atomic<i32>, 3072>;
/** As parcelas das reduções: a soma e dois máximos. */
var<workgroup> shell_sum: array<f32, 256>;
var<workgroup> shell_max_a: array<f32, 256>;
var<workgroup> shell_max_b: array<f32, 256>;
var<workgroup> shell_stage: array<vec3f, 16>;
var<workgroup> shell_total: vec3f;
var<workgroup> shell_go: u32;
var<workgroup> shell_first: u32;
var<workgroup> shell_count: u32;
var<workgroup> shell_edges: u32;
var<workgroup> shell_edge_first: u32;
var<workgroup> shell_bend_first: u32;
var<workgroup> shell_rows: u32;
var<workgroup> shell_scratch: u32;

/** Uma restrição do corpo: os nós (até quatro), os gradientes, a violação e a complacência. */
struct ShellRow {
    ok: bool,
    nodes: u32,
    idx: array<u32, 4>,
    g: array<vec3f, 4>,
    c: f32,
    compliance: f32,
}

/** A restrição `k` no estado previsto (a linearização). */
fn shell_row(k: u32) -> ShellRow {
    var out: ShellRow;
    out.ok = false;
    if (k < shell_edges) {
        let ci = shell_edge_first + k;
        let e = constraints[ci];
        if (!pool_live(constraint_live[ci >> 5u], ci)) { return out; }
        if (!pool_live(live[e.i >> 5u], e.i) || !pool_live(live[e.j >> 5u], e.j)) { return out; }
        if (bond_broken(e.break_strain)) { return out; }
        let d = particles[e.j].pred.xyz - particles[e.i].pred.xyz;
        let dist = length(d);
        if (dist < 1e-8) { return out; }
        let n = d / dist;
        out.nodes = 2u;
        out.idx[0] = e.i;
        out.idx[1] = e.j;
        out.g[0] = -n;
        out.g[1] = n;
        out.c = dist - e.rest_length;
        out.compliance = e.compliance;
        out.ok = true;
        return out;
    }
    let bi = shell_bend_first + (k - shell_edges);
    let b = bending_row(bi);
    if (!b.ok || b.torn) { return out; }
    let h = bends[bi];
    out.nodes = 4u;
    out.idx = array<u32, 4>(h.a, h.b, h.c, h.d);
    out.g = array<vec3f, 4>(b.ga, b.gb, b.gc, b.gd);
    out.c = b.c;
    out.compliance = h.compliance;
    out.ok = true;
    return out;
}

/** A restrição `k` com os gradientes guardados na linearização (`compliance` é α̃). */
fn shell_cached(k: u32) -> ShellRow {
    var out: ShellRow;
    let at = shell_scratch + SHELL_STRIDE * k;
    out.ok = rod_scratch[at + 1u].v.z > 0.5;
    out.compliance = rod_scratch[at + 1u].v.w;
    if (!out.ok) { return out; }
    let g0 = rod_scratch[at + 2u].v.xyz;
    let g1 = rod_scratch[at + 3u].v.xyz;
    let g2 = rod_scratch[at + 4u].v.xyz;
    if (k < shell_edges) {
        let e = constraints[shell_edge_first + k];
        out.nodes = 2u;
        out.idx[0] = e.i;
        out.idx[1] = e.j;
    } else {
        let h = bends[shell_bend_first + (k - shell_edges)];
        out.nodes = 4u;
        out.idx = array<u32, 4>(h.a, h.b, h.c, h.d);
    }
    out.g = array<vec3f, 4>(g0, g1, g2, -(g0 + g1 + g2));
    return out;
}

fn shell_in_body(i: u32) -> bool {
    return i >= shell_first && i - shell_first < shell_count;
}

/** A soma nas partículas da partícula `i` (o ponto fixo na escala `scale`). */
fn shell_u_of(i: u32, scale: f32) -> vec3f {
    let l = 3u * (i - shell_first);
    return vec3f(
        f32(atomicLoad(&shell_u[l])),
        f32(atomicLoad(&shell_u[l + 1u])),
        f32(atomicLoad(&shell_u[l + 2u])),
    ) / scale;
}

/** Zera a soma nas partículas do corpo (as palavras desta invocação). */
fn shell_clear(lid: u32) {
    for (var t = 0u; t < SHELL_ROUNDS; t++) {
        let l = lid + t * SHELL_THREADS;
        if (l >= 3u * shell_count) { break; }
        atomicStore(&shell_u[l], 0);
    }
}

/**
 * A escala do ponto fixo: o maior termo possível (o maior w |∇C| vezes a cota de |v| vezes `SHELL_DEGREE`) vai a 2³⁰.
 */
fn shell_scale(row_peak: f32, value_peak: f32) -> f32 {
    let bound = row_peak * value_peak * SHELL_DEGREE;
    return select(1.0, 1073741824.0 / bound, bound > 1e-20);
}

/** u += W Jᵀ v, com v a componente `part` do primeiro vetor do rascunho de cada restrição (0: x, 2: p). */
fn shell_scatter(lid: u32, part: u32, scale: f32) {
    for (var t = 0u; t < SHELL_ROUNDS; t++) {
        let k = lid + t * SHELL_THREADS;
        if (k >= shell_rows) { break; }
        let row = shell_cached(k);
        if (!row.ok) { continue; }
        let v = rod_scratch[shell_scratch + SHELL_STRIDE * k].v[part];
        for (var a = 0u; a < 4u; a++) {
            if (a >= row.nodes) { break; }
            let i = row.idx[a];
            let w = particles[i].pos.w;
            if (w <= 0.0 || !shell_in_body(i)) { continue; }
            let d = w * v * row.g[a] * scale;
            let l = 3u * (i - shell_first);
            atomicAdd(&shell_u[l], i32(round(d.x)));
            atomicAdd(&shell_u[l + 1u], i32(round(d.y)));
            atomicAdd(&shell_u[l + 2u], i32(round(d.z)));
        }
    }
}

/**
 * As reduções das parcelas das invocações, juntas: a soma de `shell_sum` e os máximos de `shell_max_a` e `shell_max_b`,
 * em `shell_total` (x, y, z). Dezesseis invocações juntam dezesseis parcelas cada, e a primeira junta as dezesseis
 * (três barreiras).
 */
fn shell_reduce(lid: u32) {
    workgroupBarrier();
    if (lid < 16u) {
        var s = vec3f(0.0);
        for (var t = 0u; t < 16u; t++) {
            let j = lid * 16u + t;
            s = vec3f(s.x + shell_sum[j], max(s.y, shell_max_a[j]), max(s.z, shell_max_b[j]));
        }
        shell_stage[lid] = s;
    }
    workgroupBarrier();
    if (lid == 0u) {
        var s = vec3f(0.0);
        for (var t = 0u; t < 16u; t++) {
            let v = shell_stage[t];
            s = vec3f(s.x + v.x, max(s.y, v.y), max(s.z, v.z));
        }
        shell_total = s;
    }
    workgroupBarrier();
}

@compute @workgroup_size(256)
fn shell_solve_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let dt = time_substep_dt(params.substeps);
    let dt2 = max(dt * dt, 1e-20);
    let body = (gid3.x + gid3.y * nwg.x * SHELL_THREADS) / SHELL_THREADS;
    if (lid == 0u) {
        let r = xpbd_ranges[min(body, arrayLength(&xpbd_ranges) - 1u)];
        let solving = body < arrayLength(&xpbd_ranges) && r.algorithm == XPBD_RANGE_ALGORITHM && r.shell != 0u
            && r.count <= SHELL_MAX_PARTICLES && (r.edge_count + r.bend_count) > 0u
            && !body_sleeping(u32(particles[r.first].block.w));
        shell_go = select(0u, 1u, solving);
        shell_first = r.first;
        shell_count = r.count;
        shell_edges = r.edge_count;
        shell_edge_first = r.first_edge;
        shell_bend_first = r.first_bend;
        shell_rows = r.edge_count + r.bend_count;
        shell_scratch = r.first_scratch;
    }
    if (workgroupUniformLoad(&shell_go) == 0u) { return; }

    // A linearização no estado previsto: o multiplicador do subpasso recomeça (zero), as ligações esticadas além da
    // ruptura caem (spec 045, T089), e cada restrição guarda o lado direito, a diagonal (o pré-condicionador), os
    // gradientes e α̃; x = 0, r = b, p = z = r/diag. As parcelas: rᵀz, o maior w |∇C| e o maior |z|.
    var rz = 0.0;
    var row_peak = 0.0;
    var z_peak = 0.0;
    shell_clear(lid);
    for (var t = 0u; t < SHELL_ROUNDS; t++) {
        let k = lid + t * SHELL_THREADS;
        if (k >= shell_rows) { break; }
        var row = shell_row(k);
        if (k < shell_edges) {
            constraints[shell_edge_first + k].lambda = 0.0;
            if (row.ok) {
                let ci = shell_edge_first + k;
                let e = constraints[ci];
                if (bond_over(particles[e.i].pred.xyz, particles[e.j].pred.xyz, e.rest_length, e.break_strain)) {
                    let limit = e.break_strain * e.rest_length;
                    constraints[ci].break_strain = BOND_BROKEN;
                    constraints[ci].released = select(0.0, 0.5 * limit * limit / e.compliance, e.compliance > 0.0);
                    row.ok = false;
                }
            }
        } else {
            let bi = shell_bend_first + (k - shell_edges);
            bends[bi].lambda = 0.0;
            let b = bending_row(bi);
            if (b.ok && b.torn) { bending_tear(bi, b.c); }
        }
        var diag = 1.0;
        var rhs = 0.0;
        if (row.ok) {
            let alpha = row.compliance / dt2;
            diag = alpha;
            for (var a = 0u; a < 4u; a++) {
                if (a >= row.nodes) { break; }
                let w = particles[row.idx[a]].pos.w;
                diag += w * dot(row.g[a], row.g[a]);
                row_peak = max(row_peak, w * length(row.g[a]));
            }
            rhs = -row.c;
            if (!(diag > 1e-20)) {
                diag = 1.0;
                rhs = 0.0;
                row.ok = false;
            }
        }
        let z = rhs / diag;
        let at = shell_scratch + SHELL_STRIDE * k;
        rod_scratch[at].v = vec4f(0.0, rhs, z, 0.0);
        rod_scratch[at + 1u].v = vec4f(diag, z, select(0.0, 1.0, row.ok), row.compliance / dt2);
        rod_scratch[at + 2u].v = vec4f(row.g[0], 0.0);
        rod_scratch[at + 3u].v = vec4f(row.g[1], 0.0);
        rod_scratch[at + 4u].v = vec4f(select(vec3f(0.0), row.g[2], row.nodes > 2u), 0.0);
        rz += rhs * z;
        z_peak = max(z_peak, abs(z));
    }
    shell_sum[lid] = rz;
    shell_max_a[lid] = row_peak;
    shell_max_b[lid] = z_peak;
    shell_reduce(lid);
    let start = workgroupUniformLoad(&shell_total);
    let rz0 = start.x;
    let rows_peak = start.y;
    var p_peak = start.z;
    var rz_old = rz0;
    for (var it = 0u; it < SHELL_CG; it++) {
        if (!(rz_old > SHELL_TOLERANCE * rz0) || !(rz0 > 0.0)) { break; }
        // A p: u = W Jᵀ p nas partículas (zeradas antes desta rodada), depois ∇C · u + α̃ p e a parcela de pᵀ A p.
        let scale = shell_scale(rows_peak, p_peak);
        shell_scatter(lid, 2u, scale);
        workgroupBarrier();
        var pap = 0.0;
        for (var t = 0u; t < SHELL_ROUNDS; t++) {
            let k = lid + t * SHELL_THREADS;
            if (k >= shell_rows) { break; }
            let row = shell_cached(k);
            let at = shell_scratch + SHELL_STRIDE * k;
            var v = rod_scratch[at].v;
            var ap = v.z;
            if (row.ok) {
                ap = row.compliance * v.z;
                for (var a = 0u; a < 4u; a++) {
                    if (a >= row.nodes) { break; }
                    let i = row.idx[a];
                    if (!shell_in_body(i)) { continue; }
                    ap += dot(row.g[a], shell_u_of(i, scale));
                }
            }
            v.w = ap;
            rod_scratch[at].v = v;
            pap += v.z * ap;
        }
        shell_sum[lid] = pap;
        shell_max_a[lid] = 0.0;
        shell_max_b[lid] = 0.0;
        shell_reduce(lid);
        let denom = workgroupUniformLoad(&shell_total).x;
        if (!(denom > 0.0)) { break; }
        let step = rz_old / denom;
        // x += a p, r −= a A p, z = r / diag; a soma nas partículas zerada para a rodada seguinte (as leituras dela
        // terminaram antes da redução).
        shell_clear(lid);
        var rz_new = 0.0;
        var z_new = 0.0;
        for (var t = 0u; t < SHELL_ROUNDS; t++) {
            let k = lid + t * SHELL_THREADS;
            if (k >= shell_rows) { break; }
            let at = shell_scratch + SHELL_STRIDE * k;
            var v = rod_scratch[at].v;
            var d = rod_scratch[at + 1u].v;
            v.x += step * v.z;
            v.y -= step * v.w;
            d.y = v.y / d.x;
            rod_scratch[at + 1u].v = d;
            rod_scratch[at].v = v;
            rz_new += v.y * d.y;
            z_new = max(z_new, abs(d.y));
        }
        shell_sum[lid] = rz_new;
        shell_max_b[lid] = z_new;
        shell_reduce(lid);
        let next = workgroupUniformLoad(&shell_total);
        let beta = next.x / max(rz_old, 1e-30);
        // p = z + β p, e a cota de |p|.
        for (var t = 0u; t < SHELL_ROUNDS; t++) {
            let k = lid + t * SHELL_THREADS;
            if (k >= shell_rows) { break; }
            let at = shell_scratch + SHELL_STRIDE * k;
            var v = rod_scratch[at].v;
            v.z = rod_scratch[at + 1u].v.y + beta * v.z;
            rod_scratch[at].v = v;
        }
        p_peak = next.z + abs(beta) * p_peak;
        rz_old = next.x;
    }

    // A correção: Δx = W Jᵀ Δλ nas partículas (com a escala do maior |Δλ|), e λ = Δλ. A soma zerada de novo (o
    // gradiente que parou no meio da rodada a deixou cheia; a redução separa o zero da soma).
    shell_clear(lid);
    var x_peak = 0.0;
    for (var t = 0u; t < SHELL_ROUNDS; t++) {
        let k = lid + t * SHELL_THREADS;
        if (k >= shell_rows) { break; }
        let x = rod_scratch[shell_scratch + SHELL_STRIDE * k].v.x;
        x_peak = max(x_peak, abs(x));
        if (k < shell_edges) { constraints[shell_edge_first + k].lambda = x; }
        else { bends[shell_bend_first + (k - shell_edges)].lambda = x; }
    }
    shell_sum[lid] = 0.0;
    shell_max_a[lid] = 0.0;
    shell_max_b[lid] = x_peak;
    shell_reduce(lid);
    let apply = shell_scale(rows_peak, workgroupUniformLoad(&shell_total).z);
    shell_scatter(lid, 0u, apply);
    workgroupBarrier();
    for (var t = 0u; t < SHELL_ROUNDS; t++) {
        let l = lid + t * SHELL_THREADS;
        if (l >= shell_count) { break; }
        let i = shell_first + l;
        particles[i].pred = vec4f(particles[i].pred.xyz + shell_u_of(i, apply), particles[i].pred.w);
    }
}
