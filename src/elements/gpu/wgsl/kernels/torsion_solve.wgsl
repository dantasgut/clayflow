// A haste de Cosserat pelo solver direto (spec 045, T072; Deul, Kugelstadt, Weiler e Bender 2018, "Direct
// Position-Based Solver for Stiff Rods"). Cada haste é uma cadeia: as partículas nos pontos (o pool do XPBD) e um
// referencial material por segmento (`RodSegment`). Por segmento k, dois blocos de três linhas:
//   estiramento e cisalhamento  Cₛ = Rₖᵀ(xⱼ − xᵢ) − l·e₃            (no referencial do segmento)
//   flexão e torção             C_b = Im(q̄ₖ qₖ₊₁) − Ω₀               (no referencial do segmento k)
// O sistema do XPBD, (J M⁻¹ Jᵀ + α̃) Δλ = −C − α̃ λ, é tridiagonal por blocos 6 × 6 numa cadeia (o bloco k só toca o k − 1
// e o k + 1): a eliminação por blocos (Thomas) o resolve exato em tempo linear, numa invocação por haste. Com isso a
// haste rígida converge com os subpassos do motor — o Gauss-Seidel por restrição pedia ~64 subpassos por quadro numa
// haste de 16 pontos (medido na T072). A correção nas orientações é pelo vetor de rotação, com a inércia diagonal do
// segmento no referencial dele.
// Jacobianos (vm = Rₖᵀ(xⱼ − xᵢ), Ω o quatérnio relativo com w ≥ 0, G = Ω.w·I − [Ω.xyz]×, Q = Rₖᵀ Rₖ₊₁):
//   Cₛ: ∂/∂xᵢ = −Rₖᵀ, ∂/∂xⱼ = Rₖᵀ, ∂/∂θₖ = Rₖᵀ[xⱼ − xᵢ]×;  C_b: ∂/∂θₖ = −½ G Rₖᵀ, ∂/∂θₖ₊₁ = ½ G Rₖᵀ.

/** As iterações de Newton por substep (o sistema linear é exato; a segunda corrige a linearização dos giros grandes). */
/** A complacência do estiramento do segmento rompido (m/N): nada o segura. */
const ROD_BROKEN_COMPLIANCE: f32 = 1e20;
const ROD_NEWTON: u32 = 2u;
/** O teto dos segmentos de uma haste (orçamento dos laços). */
const ROD_MAX_SEGMENTS: u32 = 65536u;
/** Os vetores de rascunho por segmento (`ROD_SCRATCH_PER_SEGMENT`). */
const ROD_SCRATCH: u32 = 11u;
/** O algoritmo XPBD na faixa (`SoftBodyRange.algorithm`). */
const ROD_RANGE_ALGORITHM: u32 = 1u;

alias RodM6 = array<f32, 36>;

fn rod_skew(v: vec3f) -> mat3x3f {
    return mat3x3f(vec3f(0.0, v.z, -v.y), vec3f(-v.z, 0.0, v.x), vec3f(v.y, -v.x, 0.0));
}

fn rod_diag(d: vec3f) -> mat3x3f {
    return mat3x3f(vec3f(d.x, 0.0, 0.0), vec3f(0.0, d.y, 0.0), vec3f(0.0, 0.0, d.z));
}

fn rod_rotation(q: vec4f) -> mat3x3f {
    return mat3x3f(
        quat_rotate_vec(q, vec3f(1.0, 0.0, 0.0)),
        quat_rotate_vec(q, vec3f(0.0, 1.0, 0.0)),
        quat_rotate_vec(q, vec3f(0.0, 0.0, 1.0)),
    );
}

/** O quatérnio relativo q̄ₐ q_b, com w ≥ 0 (o mesmo giro; a restrição perto do repouso). */
fn rod_relative(a: vec4f, b: vec4f) -> vec4f {
    let o = quat_mul(vec4f(-a.xyz, a.w), b);
    return select(o, -o, o.w < 0.0);
}

/** O que o solver lê de um segmento no estado previsto. */
struct RodLocal {
    /** A partícula do começo e a do fim, e as massas inversas delas. */
    i: u32,
    j: u32,
    wi: f32,
    wj: f32,
    /** A orientação prevista e a rotação dela. */
    q: vec4f,
    r: mat3x3f,
    /** xⱼ − xᵢ no referencial do segmento. */
    vm: vec3f,
    /** O inverso da inércia (referencial do segmento). */
    io: vec3f,
    /**
     * A junta com o seguinte: `next`, ativa (com flexão e torção); o quatérnio relativo e Q, sempre que há seguinte na
     * cadeia (o ponto comum acopla os dois estiramentos pela rotação relativa); G, com a junta ativa.
     */
    next: bool,
    o: vec4f,
    g: mat3x3f,
    qm: mat3x3f,
}

fn rod_local(s: u32, linked: bool) -> RodLocal {
    let seg = rod_segments[s];
    var l: RodLocal;
    l.i = seg.i;
    l.j = seg.j;
    l.wi = particles[seg.i].pos.w;
    l.wj = particles[seg.j].pos.w;
    l.q = seg.pred;
    l.r = rod_rotation(seg.pred);
    l.vm = transpose(l.r) * (particles[seg.j].pred.xyz - particles[seg.i].pred.xyz);
    l.io = seg.inertia.xyz;
    l.next = seg.has_next != 0u;
    l.o = vec4f(0.0, 0.0, 0.0, 1.0);
    l.g = rod_diag(vec3f(1.0));
    l.qm = rod_diag(vec3f(1.0));
    if (linked) {
        l.o = rod_relative(seg.pred, rod_segments[s + 1u].pred);
        l.qm = rod_rotation(l.o);
        if (l.next) { l.g = rod_diag(vec3f(l.o.w)) - rod_skew(l.o.xyz); }
    }
    return l;
}

/** Soma o bloco 3 × 3 `b` na posição (r, c) da matriz 6 × 6 (por linhas). */
fn rod_put(m: ptr<function, RodM6>, r: u32, c: u32, b: mat3x3f) {
    for (var i = 0u; i < 3u; i++) {
        for (var j = 0u; j < 3u; j++) { (*m)[(r + i) * 6u + c + j] += b[j][i]; }
    }
}

/** O bloco da diagonal do segmento k e o lado direito dele. */
fn rod_diagonal(s: u32, l: RodLocal, dt2: f32, d: ptr<function, RodM6>, b: ptr<function, array<f32, 6>>) {
    let seg = rod_segments[s];
    for (var n = 0u; n < 36u; n++) { (*d)[n] = 0.0; }
    let io = rod_diag(l.io);
    let sk = rod_skew(l.vm);
    let ws = l.wi + l.wj;
    // O segmento rompido (spec 045, T089) não segura mais os pontos: a complacência do estiramento vai ao infinito.
    let stretch = select(seg.stretch.xyz, vec3f(ROD_BROKEN_COMPLIANCE), bond_broken(seg.break_strain));
    rod_put(d, 0u, 0u, rod_diag(vec3f(ws) + stretch / dt2) + sk * io * transpose(sk));
    let cs = l.vm - vec3f(0.0, 0.0, seg.rest_length);
    for (var c = 0u; c < 3u; c++) { (*b)[c] = -cs[c] - stretch[c] / dt2 * seg.lambda_s[c]; }
    if (l.next) {
        let io_next = rod_diag(rod_segments[s + 1u].inertia.xyz);
        let cross_block = -0.5 * sk * io * transpose(l.g);
        rod_put(d, 0u, 3u, cross_block);
        rod_put(d, 3u, 0u, transpose(cross_block));
        rod_put(
            d, 3u, 3u,
            0.25 * l.g * (io + l.qm * io_next * transpose(l.qm)) * transpose(l.g) + rod_diag(seg.bend.xyz / dt2),
        );
        let cb = l.o.xyz - seg.rest.xyz;
        for (var c = 0u; c < 3u; c++) { (*b)[3u + c] = -cb[c] - seg.bend[c] / dt2 * seg.lambda_b[c]; }
    } else {
        // Sem junta: as três linhas ficam inertes (identidade, lado direito zero).
        rod_put(d, 3u, 3u, rod_diag(vec3f(1.0)));
        for (var c = 0u; c < 3u; c++) { (*b)[3u + c] = 0.0; }
    }
    // A linha sem nada que a mova (o segmento engastado: os dois pontos presos e a orientação fixa, sem complacência)
    // fica inerte: o bloco não teria inversa.
    for (var r = 0u; r < 6u; r++) {
        if (abs((*d)[r * 6u + r]) < 1e-20) {
            for (var c = 0u; c < 6u; c++) {
                (*d)[r * 6u + c] = 0.0;
                (*d)[c * 6u + r] = 0.0;
            }
            (*d)[r * 6u + r] = 1.0;
            (*b)[r] = 0.0;
        }
    }
}

/** O bloco fora da diagonal entre o segmento k (linhas) e o k + 1 (colunas), com os dois locais. */
fn rod_coupling(l: RodLocal, n: RodLocal) -> RodM6 {
    var u: RodM6;
    for (var c = 0u; c < 36u; c++) { u[c] = 0.0; }
    // O ponto comum (o fim de k, o começo de k + 1): o estiramento de um com o do outro.
    rod_put(&u, 0u, 0u, -l.wj * l.qm);
    // A orientação de k + 1: a flexão de k com o estiramento e com a flexão de k + 1 — só com a junta de k ativa (sem ela
    // as linhas da flexão de k são inertes).
    if (l.next) {
        let io_next = rod_diag(n.io);
        rod_put(&u, 3u, 0u, 0.5 * l.g * l.qm * io_next * transpose(rod_skew(n.vm)));
        if (n.next) { rod_put(&u, 3u, 3u, -0.25 * l.g * l.qm * io_next * transpose(n.g)); }
    }
    return u;
}

/** A inversa de uma 6 × 6 (Gauss-Jordan com pivô parcial; o bloco é simétrico positivo). */
fn rod_inverse(a: RodM6) -> RodM6 {
    var m: array<f32, 72>;
    for (var r = 0u; r < 6u; r++) {
        for (var c = 0u; c < 6u; c++) {
            m[r * 12u + c] = a[r * 6u + c];
            m[r * 12u + 6u + c] = select(0.0, 1.0, r == c);
        }
    }
    for (var c = 0u; c < 6u; c++) {
        var p = c;
        for (var r = c + 1u; r < 6u; r++) { if (abs(m[r * 12u + c]) > abs(m[p * 12u + c])) { p = r; } }
        for (var k = 0u; k < 12u; k++) {
            let t = m[c * 12u + k];
            m[c * 12u + k] = m[p * 12u + k];
            m[p * 12u + k] = t;
        }
        let piv = m[c * 12u + c];
        let inv = select(0.0, 1.0 / piv, abs(piv) > 1e-30);
        for (var k = 0u; k < 12u; k++) { m[c * 12u + k] *= inv; }
        for (var r = 0u; r < 6u; r++) {
            if (r == c) { continue; }
            let f = m[r * 12u + c];
            for (var k = 0u; k < 12u; k++) { m[r * 12u + k] -= f * m[c * 12u + k]; }
        }
    }
    var out: RodM6;
    for (var r = 0u; r < 6u; r++) {
        for (var c = 0u; c < 6u; c++) { out[r * 6u + c] = m[r * 12u + 6u + c]; }
    }
    return out;
}

fn rod_scratch_store(at: u32, m: RodM6, y: array<f32, 6>) {
    for (var n = 0u; n < 9u; n++) {
        rod_scratch[at + n].v = vec4f(m[4u * n], m[4u * n + 1u], m[4u * n + 2u], m[4u * n + 3u]);
    }
    rod_scratch[at + 9u].v = vec4f(y[0], y[1], y[2], y[3]);
    rod_scratch[at + 10u].v = vec4f(y[4], y[5], 0.0, 0.0);
}

fn rod_scratch_matrix(at: u32) -> RodM6 {
    var m: RodM6;
    for (var n = 0u; n < 9u; n++) {
        let v = rod_scratch[at + n].v;
        m[4u * n] = v.x;
        m[4u * n + 1u] = v.y;
        m[4u * n + 2u] = v.z;
        m[4u * n + 3u] = v.w;
    }
    return m;
}

fn rod_scratch_vector(at: u32) -> array<f32, 6> {
    let a = rod_scratch[at + 9u].v;
    let b = rod_scratch[at + 10u].v;
    return array<f32, 6>(a.x, a.y, a.z, a.w, b.x, b.y);
}

/** Um passo de Newton na haste de `count` segmentos a partir de `first` (o rascunho a partir de `scratch`). */
fn rod_newton(first: u32, count: u32, scratch: u32, dt2: f32) {
    // A eliminação para a frente: o bloco k menos a parte do k − 1 (Schur), guardados a inversa e o lado direito.
    var prev = rod_local(first, count > 1u);
    for (var k = 0u; k < ROD_MAX_SEGMENTS; k++) {
        if (k >= count) { break; }
        let s = first + k;
        var l = prev;
        if (k > 0u) { l = rod_local(s, k + 1u < count); }
        var d: RodM6;
        var b: array<f32, 6>;
        rod_diagonal(s, l, dt2, &d, &b);
        if (k > 0u) {
            let u = rod_coupling(prev, l);
            let dinv = rod_scratch_matrix(scratch + (k - 1u) * ROD_SCRATCH);
            let y = rod_scratch_vector(scratch + (k - 1u) * ROD_SCRATCH);
            // Mx = Uᵀ · D⁻¹ₖ₋₁; D −= Mx · U; b −= Mx · yₖ₋₁.
            var mx: RodM6;
            for (var r = 0u; r < 6u; r++) {
                for (var c = 0u; c < 6u; c++) {
                    var acc = 0.0;
                    for (var t = 0u; t < 6u; t++) { acc += u[t * 6u + r] * dinv[t * 6u + c]; }
                    mx[r * 6u + c] = acc;
                }
            }
            for (var r = 0u; r < 6u; r++) {
                for (var c = 0u; c < 6u; c++) {
                    var acc = 0.0;
                    for (var t = 0u; t < 6u; t++) { acc += mx[r * 6u + t] * u[t * 6u + c]; }
                    d[r * 6u + c] -= acc;
                }
                var acc_y = 0.0;
                for (var t = 0u; t < 6u; t++) { acc_y += mx[r * 6u + t] * y[t]; }
                b[r] -= acc_y;
            }
        }
        rod_scratch_store(scratch + k * ROD_SCRATCH, rod_inverse(d), b);
        prev = l;
    }
    // A volta: xₖ = D⁻¹ₖ (yₖ − U xₖ₊₁), guardado no lugar do lado direito.
    var x_next = array<f32, 6>(0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    for (var t = 0u; t < ROD_MAX_SEGMENTS; t++) {
        if (t >= count) { break; }
        let k = count - 1u - t;
        let at = scratch + k * ROD_SCRATCH;
        var rhs = rod_scratch_vector(at);
        if (k + 1u < count) {
            let u = rod_coupling(rod_local(first + k, true), rod_local(first + k + 1u, k + 2u < count));
            for (var r = 0u; r < 6u; r++) {
                var acc = 0.0;
                for (var c = 0u; c < 6u; c++) { acc += u[r * 6u + c] * x_next[c]; }
                rhs[r] -= acc;
            }
        }
        let dinv = rod_scratch_matrix(at);
        var x: array<f32, 6>;
        for (var r = 0u; r < 6u; r++) {
            var acc = 0.0;
            for (var c = 0u; c < 6u; c++) { acc += dinv[r * 6u + c] * rhs[c]; }
            x[r] = acc;
        }
        rod_scratch[at + 9u].v = vec4f(x[0], x[1], x[2], x[3]);
        rod_scratch[at + 10u].v = vec4f(x[4], x[5], 0.0, 0.0);
        x_next = x;
    }
    // Os giros: Δθₖ = (R xₛ) × (xⱼ − xᵢ) − ½ Rₖ Gₖᵀ x_bₖ + ½ Rₖ₋₁ Gₖ₋₁ᵀ x_bₖ₋₁, no estado de antes da correção; guardados
    // no primeiro vetor do rascunho.
    var carry = vec3f(0.0);
    for (var k = 0u; k < ROD_MAX_SEGMENTS; k++) {
        if (k >= count) { break; }
        let l = rod_local(first + k, k + 1u < count);
        let x = rod_scratch_vector(scratch + k * ROD_SCRATCH);
        let xs = vec3f(x[0], x[1], x[2]);
        let xb = vec3f(x[3], x[4], x[5]);
        var dth = carry + cross(l.r * xs, l.r * l.vm);
        carry = vec3f(0.0);
        if (l.next) {
            let gb = l.r * (transpose(l.g) * xb);
            dth -= 0.5 * gb;
            carry = 0.5 * gb;
        }
        rod_scratch[scratch + k * ROD_SCRATCH].v = vec4f(dth, 0.0);
    }
    // As correções: os multiplicadores, as partículas e as orientações.
    for (var k = 0u; k < ROD_MAX_SEGMENTS; k++) {
        if (k >= count) { break; }
        let s = first + k;
        let at = scratch + k * ROD_SCRATCH;
        let x = rod_scratch_vector(at);
        let xs = vec3f(x[0], x[1], x[2]);
        let xb = vec3f(x[3], x[4], x[5]);
        rod_segments[s].lambda_s = vec4f(rod_segments[s].lambda_s.xyz + xs, 0.0);
        rod_segments[s].lambda_b = vec4f(rod_segments[s].lambda_b.xyz + xb, 0.0);
        let seg = rod_segments[s];
        let r = rod_rotation(seg.pred);
        let dp = r * xs;
        let wi = particles[seg.i].pos.w;
        let wj = particles[seg.j].pos.w;
        particles[seg.i].pred = vec4f(particles[seg.i].pred.xyz - wi * dp, particles[seg.i].pred.w);
        particles[seg.j].pred = vec4f(particles[seg.j].pred.xyz + wj * dp, particles[seg.j].pred.w);
        let io = seg.inertia.xyz;
        if (any(io != vec3f(0.0))) {
            let dth = rod_scratch[at].v.xyz;
            let d = r * (io * (transpose(r) * dth));
            rod_segments[s].pred = quat_normalize(seg.pred + 0.5 * quat_mul(vec4f(d, 0.0), seg.pred));
        }
    }
}

/** A energia da flexão e da torção da junta entre o segmento `s` e o seguinte: ½·Σ C²/α, C = Im(q̄ₛ qₛ₊₁) − Ω₀. */
fn rod_joint_energy(s: u32) -> f32 {
    let seg = rod_segments[s];
    let cb = rod_relative(seg.pred, rod_segments[s + 1u].pred).xyz - seg.rest.xyz;
    var e = 0.0;
    for (var c = 0u; c < 3u; c++) {
        if (seg.bend[c] > 0.0) { e += 0.5 * cb[c] * cb[c] / seg.bend[c]; }
    }
    return e;
}

/** Uma haste por invocação (a faixa do corpo): a predição das orientações, os passos de Newton e a velocidade angular. */
@compute @workgroup_size(WORKGROUP_SIZE)
fn rod_solve_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let body = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (body >= arrayLength(&xpbd_ranges)) { return; }
    let r = xpbd_ranges[body];
    if (r.algorithm != ROD_RANGE_ALGORITHM || r.segment_count == 0u) { return; }
    // O corpo que dorme (spec 045, T047) não é resolvido.
    if (body_sleeping(u32(particles[r.first].block.w))) { return; }
    let dt = time_substep_dt(params.substeps);
    let dt2 = dt * dt;
    let first = r.first_segment;
    let count = r.segment_count;
    for (var k = 0u; k < ROD_MAX_SEGMENTS; k++) {
        if (k >= count) { break; }
        let seg = rod_segments[first + k];
        let free = any(seg.inertia.xyz != vec3f(0.0));
        rod_segments[first + k].pred = select(seg.q, quat_integrate(seg.q, seg.omega.xyz, dt), free);
        rod_segments[first + k].lambda_s = vec4f(0.0);
        rod_segments[first + k].lambda_b = vec4f(0.0);
    }
    for (var it = 0u; it < ROD_NEWTON; it++) { rod_newton(first, count, r.first_scratch, dt2); }
    // A ruptura (spec 045, T089): o segmento esticado além do limite rompe, com a energia do estiramento, e perde as
    // juntas com os vizinhos (a cadeia passa a duas, resolvidas no mesmo sistema).
    for (var k = 0u; k < ROD_MAX_SEGMENTS; k++) {
        if (k >= count) { break; }
        let seg = rod_segments[first + k];
        let xi = particles[seg.i].pred.xyz;
        let xj = particles[seg.j].pred.xyz;
        if (!bond_over(xi, xj, seg.rest_length, seg.break_strain)) { continue; }
        // A energia solta: a do estiramento no limite (o excesso é movimento) e a das juntas com os vizinhos, que caem junto.
        let c = seg.break_strain * seg.rest_length;
        var released = select(0.0, 0.5 * c * c / seg.stretch.z, seg.stretch.z > 0.0);
        if (seg.has_next != 0u) { released += rod_joint_energy(first + k); }
        if (k > 0u && rod_segments[first + k - 1u].has_next != 0u) { released += rod_joint_energy(first + k - 1u); }
        rod_segments[first + k].break_strain = BOND_BROKEN;
        rod_segments[first + k].released = released;
        rod_segments[first + k].has_next = 0u;
        if (k > 0u) { rod_segments[first + k - 1u].has_next = 0u; }
    }
    for (var k = 0u; k < ROD_MAX_SEGMENTS; k++) {
        if (k >= count) { break; }
        let seg = rod_segments[first + k];
        if (any(seg.inertia.xyz != vec3f(0.0))) {
            rod_segments[first + k].omega = vec4f(quat_delta_omega(seg.pred, seg.q, 1.0 / dt), 0.0);
            rod_segments[first + k].q = seg.pred;
        }
    }
}
