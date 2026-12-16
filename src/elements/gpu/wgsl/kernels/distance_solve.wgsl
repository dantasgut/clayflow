// portado de legacy/elements/physics/gpu/wgsl/kernels/distance_solve.wgsl.ts
// Restrições de distância (XPBD) por cor (spec 034, T061b). As arestas de um corpo vêm coloridas da criação (as da
// mesma cor não compartilham partícula) e cada corpo é resolvido por um grupo de trabalho (`distance_solve_body_main`,
// um grupo por faixa `SoftBodyRange`): as invocações dividem as arestas da cor corrente, e uma barreira separa as cores
// e as iterações (Gauss-Seidel por cor) — um despacho por substep. As avulsas (`XPBD_SERIAL_COLOR`, que ligam
// partículas de qualquer corpo) vão uma a uma (`distance_solve_serial_main`, uma invocação).
// Antes, uma invocação percorria todas as restrições de todos os corpos a cada substep: o pano de 32 × 32 custava 15 ms
// por quadro com uma iteração, e com uma só ele não convergia — a correção pendente virava velocidade e o pano ganhava
// energia (girava por cima dos pinos).

const XPBD_SERIAL_COLOR: u32 = 255u;
/** O teto das cores das arestas de um corpo (`XPBD_EDGE_COLORS`, `DistanceConstraint.ts`). */
const XPBD_EDGE_COLORS: u32 = 63u;
/** Teto das iterações por substep e das rodadas de arestas por invocação (orçamento dos laços). */
const XPBD_MAX_ITERATIONS: u32 = 16u;
const XPBD_EDGE_ROUNDS: u32 = 4096u;
/** Teto das restrições percorridas pela invocação serial (orçamento do laço). */
const XPBD_SERIAL_BUDGET: u32 = 4194304u;
/** Invocações do grupo de um corpo (o máximo portátil por grupo): mais invocações dividem cada cor. */
const XPBD_BODY_THREADS: u32 = 256u;

/** O teto das cores das dobradiças de um corpo (`XPBD_BEND_COLORS`, `BendingConstraint.ts`). */
const XPBD_BEND_COLORS: u32 = 32u;

var<workgroup> xpbd_body_first: u32;
var<workgroup> xpbd_body_edges: u32;
var<workgroup> xpbd_body_colors: u32;
/** Início de cada cor nas arestas do corpo (as arestas vêm ordenadas por cor da criação); a última, o fim. */
var<workgroup> xpbd_color_start: array<u32, 64>;
/** As dobradiças do corpo (spec 045, T071): o começo, quantas, as cores e o início de cada cor. */
var<workgroup> xpbd_bend_first: u32;
var<workgroup> xpbd_bend_count: u32;
var<workgroup> xpbd_bend_colors: u32;
var<workgroup> xpbd_bend_start: array<u32, 33>;
/** Os volumes dos tetraedros do corpo (spec 045, T073): o começo, quantos, as cores e o início de cada cor. */
const XPBD_VOLUME_COLORS: u32 = 63u;
var<workgroup> xpbd_volume_first: u32;
var<workgroup> xpbd_volume_count: u32;
var<workgroup> xpbd_volume_colors: u32;
var<workgroup> xpbd_volume_start: array<u32, 64>;

/** Resolve a restrição `ci` (viva, entre partículas vivas). */
fn distance_solve_one(ci: u32, dt2: f32) {
    let c = constraints[ci];
    // Slot livre do pool de restrições, ou restrição que aponta para slot livre (corpo removido antes): ignorada.
    if (!pool_live(constraint_live[ci >> 5u], ci)) { return; }
    if (!pool_live(live[c.i >> 5u], c.i) || !pool_live(live[c.j >> 5u], c.j)) { return; }
    // A ligação rompida não é mais resolvida (spec 045, T089).
    if (bond_broken(c.break_strain)) { return; }
    let pA = particles[c.i].pred.xyz;
    let pB = particles[c.j].pred.xyz;

    let diff = pB - pA;
    let dist = length(diff);
    if (dist < 1e-8) { return; }  // partículas coincidentes — skip

    let n           = diff / dist;                          // de A → B
    let C           = dist - c.rest_length;                 // violação
    // Esticada além da deformação de ruptura: rompe, com a energia que guardava no limite (½ C²/α com C no limite — o
    // excesso da predição do subpasso é movimento, não energia guardada).
    let limit = c.break_strain * c.rest_length;
    if (bond_over(pA, pB, c.rest_length, c.break_strain)) {
        constraints[ci].break_strain = BOND_BROKEN;
        constraints[ci].released = select(0.0, 0.5 * limit * limit / c.compliance, c.compliance > 0.0);
        return;
    }
    let wA          = particles[c.i].pos.w;                 // invMass A
    let wB          = particles[c.j].pos.w;                 // invMass B
    let alpha_tilde = c.compliance / dt2;                   // compliance normalizado
    // O acumulado das iterações anteriores do substep (zerado no começo dele).
    let dLambda     = xpbd_delta_lambda_acc(C, c.lambda, wA + wB, alpha_tilde);
    constraints[ci].lambda = c.lambda + dLambda;

    // pA.pred -= wA * dLambda * n  (= xpbd_position_correction com sinal A)
    particles[c.i].pred = vec4f(pA - wA * dLambda * n, particles[c.i].pred.w);
    // pB.pred += wB * dLambda * n  (sinal oposto ao de A)
    particles[c.j].pred = vec4f(pB + wB * dLambda * n, particles[c.j].pred.w);
}

/**
 * As arestas, as dobradiças e os volumes do corpo de cada grupo (um grupo por faixa), uma cor depois da outra — as das
 * arestas, depois as das dobradiças, depois as dos volumes —, `params.constraint_iterations` vezes.
 */
@compute @workgroup_size(256)
fn distance_solve_body_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    let dt = time_substep_dt(params.substeps);
    let dt2 = dt * dt;
    // Índice linear (Dispatcher.invocations: os grupos em x/y); o grupo é o corpo.
    let body = (gid3.x + gid3.y * nwg.x * 256u) / XPBD_BODY_THREADS;
    if (lid == 0u) {
        let r = xpbd_ranges[min(body, arrayLength(&xpbd_ranges) - 1u)];
        // O corpo que dorme (spec 045, T046/T047) não é resolvido: o grupo inteiro sai — o mesmo que tirar a faixa dele do
        // disparo, sem compactar.
        let solving = body < arrayLength(&xpbd_ranges) && r.algorithm == XPBD_RANGE_ALGORITHM
            && (r.edge_count > 0u || r.bend_count > 0u || r.volume_count > 0u)
            && !body_sleeping(u32(particles[r.first].block.w));
        // As arestas e as dobradiças da casca rígida são do gradiente conjugado (C26; `shell_solve.wgsl`).
        let gauss = solving && r.shell == 0u;
        xpbd_body_first = r.first_edge;
        xpbd_body_edges = select(0u, r.edge_count, gauss);
        xpbd_body_colors = select(0u, min(r.edge_colors, XPBD_EDGE_COLORS), gauss);
        xpbd_bend_first = r.first_bend;
        xpbd_bend_count = select(0u, r.bend_count, gauss);
        xpbd_bend_colors = select(0u, min(r.bend_colors, XPBD_BEND_COLORS), gauss);
        xpbd_volume_first = r.first_volume;
        xpbd_volume_count = select(0u, r.volume_count, solving);
        xpbd_volume_colors = select(0u, min(r.volume_colors, XPBD_VOLUME_COLORS), solving);
    }
    // Uniformes no grupo (as barreiras do laço pedem o mesmo caminho em todas as invocações).
    let edges = workgroupUniformLoad(&xpbd_body_edges);
    let colors = workgroupUniformLoad(&xpbd_body_colors);
    let first = workgroupUniformLoad(&xpbd_body_first);
    let bend_count = workgroupUniformLoad(&xpbd_bend_count);
    let bend_colors = workgroupUniformLoad(&xpbd_bend_colors);
    let bend_first = workgroupUniformLoad(&xpbd_bend_first);
    let volume_count = workgroupUniformLoad(&xpbd_volume_count);
    let volume_colors = workgroupUniformLoad(&xpbd_volume_colors);
    let volume_first = workgroupUniformLoad(&xpbd_volume_first);
    // Os trechos das cores: onde a cor muda nas arestas ordenadas.
    if (lid == 0u) {
        xpbd_color_start[colors] = edges;
        xpbd_bend_start[bend_colors] = bend_count;
        xpbd_volume_start[volume_colors] = volume_count;
    }
    for (var t = 0u; t < XPBD_EDGE_ROUNDS; t++) {
        let k = lid + t * XPBD_BODY_THREADS;
        if (k >= edges) { break; }
        // O multiplicador acumulado recomeça em cada substep (um despacho por substep).
        constraints[first + k].lambda = 0.0;
        let c = constraints[first + k].color;
        let prev = constraints[first + max(k, 1u) - 1u].color;
        if (color_begins(k, c, prev, XPBD_EDGE_COLORS)) { xpbd_color_start[c] = k; }
    }
    for (var t = 0u; t < XPBD_EDGE_ROUNDS; t++) {
        let k = lid + t * XPBD_BODY_THREADS;
        if (k >= bend_count) { break; }
        bends[bend_first + k].lambda = 0.0;
        let c = bends[bend_first + k].color;
        let prev = bends[bend_first + max(k, 1u) - 1u].color;
        if (color_begins(k, c, prev, XPBD_BEND_COLORS)) { xpbd_bend_start[c] = k; }
    }
    for (var t = 0u; t < XPBD_EDGE_ROUNDS; t++) {
        let k = lid + t * XPBD_BODY_THREADS;
        if (k >= volume_count) { break; }
        volumes[volume_first + k].lambda = 0.0;
        let c = volumes[volume_first + k].color;
        let prev = volumes[volume_first + max(k, 1u) - 1u].color;
        if (color_begins(k, c, prev, XPBD_VOLUME_COLORS)) { xpbd_volume_start[c] = k; }
    }
    // Os multiplicadores zerados acima são lidos por outras invocações nas cores.
    storageBarrier();
    workgroupBarrier();
    for (var it = 0u; it < XPBD_MAX_ITERATIONS; it++) {
        if (it >= params.constraint_iterations) { break; }
        for (var color = 0u; color < XPBD_EDGE_COLORS; color++) {
            if (color >= colors) { break; }
            let begin = xpbd_color_start[color];
            let end = xpbd_color_start[color + 1u];
            for (var t = 0u; t < XPBD_EDGE_ROUNDS; t++) {
                let k = begin + lid + t * XPBD_BODY_THREADS;
                if (k >= end) { break; }
                distance_solve_one(first + k, dt2);
            }
            // A cor seguinte vê as posições desta (Gauss-Seidel por cor).
            storageBarrier();
            workgroupBarrier();
        }
        for (var color = 0u; color < XPBD_BEND_COLORS; color++) {
            if (color >= bend_colors) { break; }
            let begin = xpbd_bend_start[color];
            let end = xpbd_bend_start[color + 1u];
            for (var t = 0u; t < XPBD_EDGE_ROUNDS; t++) {
                let k = begin + lid + t * XPBD_BODY_THREADS;
                if (k >= end) { break; }
                bending_solve_one(bend_first + k, dt2);
            }
            storageBarrier();
            workgroupBarrier();
        }
        for (var color = 0u; color < XPBD_VOLUME_COLORS; color++) {
            if (color >= volume_colors) { break; }
            let begin = xpbd_volume_start[color];
            let end = xpbd_volume_start[color + 1u];
            for (var t = 0u; t < XPBD_EDGE_ROUNDS; t++) {
                let k = begin + lid + t * XPBD_BODY_THREADS;
                if (k >= end) { break; }
                volume_solve_one(volume_first + k, dt2);
            }
            storageBarrier();
            workgroupBarrier();
        }
    }
}

/** As restrições avulsas (`XPBD_SERIAL_COLOR`), uma a uma, `params.constraint_iterations` vezes (uma invocação). */
@compute @workgroup_size(1)
fn distance_solve_serial_main() {
    let dt = time_substep_dt(params.substeps);
    let dt2 = dt * dt;
    for (var k = 0u; k < XPBD_SERIAL_BUDGET; k++) {
        if (k >= params.constraint_count) { break; }
        if (constraints[k].color == XPBD_SERIAL_COLOR) { constraints[k].lambda = 0.0; }
    }
    for (var it = 0u; it < XPBD_MAX_ITERATIONS; it++) {
        if (it >= params.constraint_iterations) { break; }
        for (var k = 0u; k < XPBD_SERIAL_BUDGET; k++) {
            if (k >= params.constraint_count) { break; }
            if (constraints[k].color == XPBD_SERIAL_COLOR) { distance_solve_one(k, dt2); }
        }
    }
}
