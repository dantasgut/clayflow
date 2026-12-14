// Tipos de material do MPM (`MPMSimParams.material_id`).
const MPM_MATERIAL_ELASTIC: u32 = 0u;
const MPM_MATERIAL_FLUID:   u32 = 2u;

// A lei do sólido por corpo (`MPMMaterialRow.law`, spec 045, T081): elástico (Neo-Hookean), von Mises com
// endurecimento linear, neve (Stomakhin et al. 2013) e Drucker-Prager (Klár et al. 2016). As três plásticas guardam o
// estado plástico da partícula em `F_col1.w` (von Mises: a deformação plástica equivalente; neve: ln Jp; Drucker-Prager:
// o volume logarítmico da correção de volume) e a energia dissipada por volume de repouso (J/m³) em `F_col2.w`.
const MPM_LAW_ELASTIC:  u32 = 0u;
const MPM_LAW_MISES:    u32 = 1u;
const MPM_LAW_SNOW:     u32 = 2u;
const MPM_LAW_DRUCKER:  u32 = 3u;

/** Varreduras de Jacobi da SVD (orçamento fixo; a convergência é quadrática, 6 bastam em f32). */
const MPM_SVD_SWEEPS: u32 = 6u;
/** O menor valor singular aceito no logaritmo (a partícula quase esmagada). */
const MPM_SIGMA_MIN: f32 = 1e-4;

/** A decomposição F = U diag(s) Vᵀ, U e V rotações, s em ordem decrescente (o último negativo se det F < 0). */
struct MpmSvd {
    u: mat3x3f,
    s: vec3f,
    v: mat3x3f,
}

/** Uma rotação de Jacobi no plano (p, q) de A simétrica: zera A[p][q]; acumula a rotação em V. */
fn mpm_jacobi(a: ptr<function, mat3x3f>, v: ptr<function, mat3x3f>, p: u32, q: u32) {
    let apq = (*a)[q][p];
    if (abs(apq) <= 1e-30) { return; }
    let theta = ((*a)[q][q] - (*a)[p][p]) / (2.0 * apq);
    let t = select(-1.0, 1.0, theta >= 0.0) / (abs(theta) + sqrt(theta * theta + 1.0));
    let c = inverseSqrt(t * t + 1.0);
    let s = t * c;
    var r = mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    r[p][p] = c;
    r[q][q] = c;
    r[q][p] = s;
    r[p][q] = -s;
    *a = mat3_transpose(r) * (*a) * r;
    *v = (*v) * r;
}

/** Um vetor unitário ortogonal a `a` (unitário). */
fn mpm_orthogonal(a: vec3f) -> vec3f {
    let b = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(a.x) > 0.7);
    return normalize(cross(a, b));
}

/** A SVD de F pelos autovetores de FᵀF (Jacobi) e U por Gram-Schmidt das colunas de F V. */
fn mpm_svd(f: mat3x3f) -> MpmSvd {
    var a = mat3_transpose(f) * f;
    var v = mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    for (var k = 0u; k < MPM_SVD_SWEEPS; k++) {
        mpm_jacobi(&a, &v, 0u, 1u);
        mpm_jacobi(&a, &v, 0u, 2u);
        mpm_jacobi(&a, &v, 1u, 2u);
    }
    var d = vec3f(a[0][0], a[1][1], a[2][2]);
    // Em ordem decrescente (Gram-Schmidt mais estável pela maior coluna).
    for (var i = 0u; i < 2u; i++) {
        for (var j = 0u; j < 2u - i; j++) {
            if (d[j] < d[j + 1u]) {
                let dt = d[j];
                d[j] = d[j + 1u];
                d[j + 1u] = dt;
                let vt = v[j];
                v[j] = v[j + 1u];
                v[j + 1u] = vt;
            }
        }
    }
    // V é rotação (det +1).
    if (dot(cross(v[0], v[1]), v[2]) < 0.0) { v[2] = -v[2]; }
    let b0 = f * v[0];
    let b1 = f * v[1];
    let b2 = f * v[2];
    let l0 = length(b0);
    let u0 = select(vec3f(1.0, 0.0, 0.0), b0 / l0, l0 > 1e-12);
    let w1 = b1 - dot(u0, b1) * u0;
    let l1 = length(w1);
    let u1 = select(mpm_orthogonal(u0), w1 / l1, l1 > 1e-12);
    let u2 = cross(u0, u1);
    return MpmSvd(
        mat3x3f(u0, u1, u2),
        vec3f(l0, dot(u1, b1), dot(u2, b2)),
        v,
    );
}

/** U diag(s) Vᵀ. */
fn mpm_compose(u: mat3x3f, s: vec3f, v: mat3x3f) -> mat3x3f {
    return mat3x3f(u[0] * s.x, u[1] * s.y, u[2] * s.z) * mat3_transpose(v);
}

/** A deformação logarítmica (Hencky) principal: ln s, com o piso. */
fn mpm_hencky(s: vec3f) -> vec3f {
    return log(max(s, vec3f(MPM_SIGMA_MIN)));
}

/** A energia de Hencky por volume de repouso: μ |ε|² + λ/2 (tr ε)². */
fn mpm_hencky_energy(e: vec3f, mu: f32, lambda: f32) -> f32 {
    let tr = e.x + e.y + e.z;
    return mu * dot(e, e) + 0.5 * lambda * tr * tr;
}

/** O fator de endurecimento da neve, e^{ξ(1 − Jp)}, de ln Jp, até o teto `MPM_SNOW_HARDENING_MAX` (o do passo). */
fn mpm_snow_hardening(xi: f32, log_jp: f32) -> f32 {
    return min(exp(min(xi * (1.0 - exp(log_jp)), 30.0)), MPM_SNOW_HARDENING_MAX);
}

/** A energia do corotacional fixo da neve por volume de repouso: μ Σ(sᵢ − 1)² + λ/2 (J − 1)². */
fn mpm_corotated_energy(s: vec3f, mu: f32, lambda: f32) -> f32 {
    let d = s - vec3f(1.0);
    let j = s.x * s.y * s.z;
    return mu * dot(d, d) + 0.5 * lambda * (j - 1.0) * (j - 1.0);
}

/**
 * A energia elástica por volume de repouso de uma partícula sólida pela lei `law` (a do P2G): Neo-Hookean na elástica,
 * Hencky em von Mises e Drucker-Prager, corotacional fixo endurecido na neve. `state` é o estado plástico (`F_col1.w`).
 */
fn mpm_elastic_energy(f: mat3x3f, law: u32, mu: f32, lambda: f32, xi: f32, state: f32) -> f32 {
    if (law == MPM_LAW_ELASTIC) {
        let trace = dot(f[0], f[0]) + dot(f[1], f[1]) + dot(f[2], f[2]);
        let log_j = log(max(mat3_det(f), 1e-6));
        return 0.5 * mu * (trace - 3.0) - mu * log_j + 0.5 * lambda * log_j * log_j;
    }
    let svd = mpm_svd(f);
    if (law == MPM_LAW_SNOW) {
        let h = mpm_snow_hardening(xi, state);
        return mpm_corotated_energy(svd.s, mu * h, lambda * h);
    }
    return mpm_hencky_energy(mpm_hencky(svd.s), mu, lambda);
}

/**
 * A tensão de Kirchhoff τ = P Fᵀ de uma partícula sólida de lei plástica (a elástica fica no P2G, Neo-Hookean): Hencky,
 * U (2μ ε + λ tr ε I) Uᵀ, em von Mises e Drucker-Prager; o corotacional fixo endurecido na neve,
 * 2μ (F − R) Fᵀ + λ J (J − 1) I com R = U Vᵀ.
 */
fn mpm_kirchhoff(f: mat3x3f, law: u32, mu: f32, lambda: f32, xi: f32, state: f32) -> mat3x3f {
    let svd = mpm_svd(f);
    if (law == MPM_LAW_SNOW) {
        let h = mpm_snow_hardening(xi, state);
        let r = svd.u * mat3_transpose(svd.v);
        let j = svd.s.x * svd.s.y * svd.s.z;
        let k = lambda * h * j * (j - 1.0);
        return 2.0 * mu * h * (f - r) * mat3_transpose(f)
            + mat3x3f(vec3f(k, 0.0, 0.0), vec3f(0.0, k, 0.0), vec3f(0.0, 0.0, k));
    }
    let e = mpm_hencky(svd.s);
    let tau = 2.0 * mu * e + vec3f(lambda * (e.x + e.y + e.z));
    let u = svd.u;
    return mat3x3f(u[0] * tau.x, u[1] * tau.y, u[2] * tau.z) * mat3_transpose(u);
}

/**
 * O resultado do retorno: o gradiente elástico projetado, o estado plástico novo, a energia dissipada (J/m³) e o
 * tamanho do passo plástico na deformação de Hencky (|ε − ε_projetada|: o quanto o grão cedeu neste subpasso).
 */
struct MpmPlastic {
    f: mat3x3f,
    state: f32,
    dissipated: f32,
    flow: f32,
}

/**
 * O retorno ao limite de escoamento no gradiente de deformação elástico de tentativa `f` (spec 045, T081), pela lei
 * `law` com os parâmetros da linha do material (`a`, `b`, `c`; ver `MPMMaterialRow`) e o estado plástico `state`:
 *
 * - von Mises (a = σy, b = H): em Hencky, a parte desviadora |ε̂| volta ao raio √(2/3)(σy + H α)/(2μ), com
 *   Δγ = (2μ|ε̂| − √(2/3)(σy + H α)) / (2μ + 2H/3) e α += √(2/3) Δγ;
 * - neve (a = θc, b = θs, c = ξ): os valores singulares presos em [1 − θc, 1 + θs]; ln Jp ganha ln(J_tent / J_novo);
 * - Drucker-Prager (a = α, o cone casado em deformação plana — `mpmLawOf`; b = a tensão média de tração no vértice
 *   do cone, c·cot φ): em Hencky deslocado pelo vértice, a tração projeta no vértice e a compressão fora do cone volta
 *   à superfície dele (Klár et al. 2016).
 *
 * A energia dissipada é a elástica de tentativa menos a projetada (≥ 0: a projeção é sobre a superfície de escoamento).
 */
fn mpm_plastic_return(
    f: mat3x3f,
    law: u32,
    mu: f32,
    lambda: f32,
    a: f32,
    b: f32,
    c: f32,
    state: f32,
) -> MpmPlastic {
    var out = MpmPlastic(f, state, 0.0, 0.0);
    if (law == MPM_LAW_ELASTIC) { return out; }
    let svd = mpm_svd(f);
    if (law == MPM_LAW_SNOW) {
        let s = clamp(svd.s, vec3f(1.0 - a), vec3f(1.0 + b));
        let j_trial = svd.s.x * svd.s.y * svd.s.z;
        let j_new = s.x * s.y * s.z;
        let h = mpm_snow_hardening(c, state);
        out.f = mpm_compose(svd.u, s, svd.v);
        out.state = state + log(max(j_trial, 1e-6)) - log(max(j_new, 1e-6));
        out.flow = length(mpm_hencky(svd.s) - mpm_hencky(s));
        out.dissipated = max(
            mpm_corotated_energy(svd.s, mu * h, lambda * h) - mpm_corotated_energy(s, mu * h, lambda * h),
            0.0,
        );
        return out;
    }
    let e = mpm_hencky(svd.s);
    let tr = e.x + e.y + e.z;
    var e_new = e;
    if (law == MPM_LAW_MISES) {
        let dev = e - vec3f(tr / 3.0);
        let norm = length(dev);
        let radius = sqrt(2.0 / 3.0) * (a + b * state);
        let f_trial = 2.0 * mu * norm - radius;
        if (f_trial <= 0.0 || norm <= 0.0) { return out; }
        let dgamma = f_trial / (2.0 * mu + (2.0 / 3.0) * b);
        e_new = e - dgamma * dev / norm;
        out.state = state + sqrt(2.0 / 3.0) * dgamma;
    } else {
        // A correção de volume de Klár et al. (2016, §7.3; a forma do `taichi_elements`): o estado guarda o volume
        // (logarítmico) que o grão ganhou além do vértice do cone; somado ao traço, o grão solto só volta a ter tensão
        // depois de compactado de novo — sem ela, o grão expandido no vértice escorre como líquido e o monte nunca para.
        // O vértice do cone em deformação: a tensão média de tração b (Pa) ⇒ tr ε = 3b / (3λ + 2μ).
        let apex = 3.0 * b / (3.0 * lambda + 2.0 * mu);
        let tr_s = tr + state - apex;
        if (tr_s >= 0.0) {
            // Tração além do vértice: volta ao vértice (sem cisalhamento); o excesso de volume fica no estado.
            e_new = vec3f(apex / 3.0);
            out.state = tr_s;
        } else {
            out.state = 0.0;
            let dev = e - vec3f((tr + state) / 3.0);
            let norm = length(dev) + 1e-20;
            let dgamma = norm + (3.0 * lambda + 2.0 * mu) / (2.0 * mu) * tr_s * a;
            if (dgamma <= 0.0) { return out; }
            e_new = e - dgamma * dev / norm;
        }
    }
    let s_new = exp(e_new);
    out.f = mpm_compose(svd.u, s_new, svd.v);
    out.dissipated = max(mpm_hencky_energy(e, mu, lambda) - mpm_hencky_energy(e_new, mu, lambda), 0.0);
    out.flow = length(e - e_new);
    return out;
}
