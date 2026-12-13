// O contato do solver de corpos rígidos (spec 004; spec 046, R10): a restrição de não penetração "mole" por subpasso,
// o atrito no cone de Coulomb e a matemática comum de um ponto de contato. Requer `constants` e o struct
// `RBSimParams`.

// ── A restrição mole (Catto, "Solver2D: Soft Step", 2024) ───────────────────────────────────────────────────────────
// A penetração é desfeita por uma mola amortecida de frequência `contact_hertz` e amortecimento `contact_damping`,
// integrada de forma implícita no subpasso `h`: a velocidade pedida é `bias_rate · s` (s: a separação, negativa com
// penetração), e o impulso é escalado para que a mola não devolva mais energia do que recebeu. Três coeficientes:
// `x` a taxa do viés (1/s), `y` a escala da massa, `z` a escala do impulso acumulado.
fn lcp_softness(hertz: f32, damping: f32, h: f32) -> vec3f {
    if (hertz <= 0.0) { return vec3f(0.0, 1.0, 0.0); }
    let omega = TAU * hertz;
    let a1 = 2.0 * damping + h * omega;
    let a2 = h * omega * a1;
    let a3 = 1.0 / (1.0 + a2);
    return vec3f(omega / a1, a2 * a3, a3);
}

/// Um passo do contato normal. `separation`: a folga atual do ponto (negativa com penetração); `v_n`: a velocidade
/// relativa na normal; `mass`: a massa efetiva (1 / a diagonal); `lambda`: o impulso acumulado; `biased`: com a
/// correção de penetração (falso no relaxamento). Devolve (o incremento, o novo acumulado).
/// Com folga, o viés `s / h` deixa as formas se aproximarem só até se tocarem (o contato previsto). Com penetração
/// além de `penetration_slop`, a mola amortecida, com a velocidade de saída limitada a `push_limit`.
fn lcp_normal_step(separation: f32, v_n: f32, mass: f32, lambda: f32, biased: bool, params: RBSimParams) -> vec2f {
    let h = params.gravity.w;
    var bias = 0.0;
    var mass_scale = 1.0;
    var impulse_scale = 0.0;
    if (separation > 0.0) {
        bias = separation / h;
    } else if (biased) {
        // A frequência do contato não passa de um quarto da taxa dos subpassos (a mola ficaria mais dura que o passo).
        let soft = lcp_softness(min(params.contact_hertz, 0.25 / h), params.contact_damping, h);
        bias = max(soft.x * min(separation + params.penetration_slop, 0.0), -params.push_limit);
        mass_scale = soft.y;
        impulse_scale = soft.z;
    }
    let delta = -mass * mass_scale * (v_n + bias) - impulse_scale * lambda;
    let next = max(lambda + delta, 0.0);   // Signorini: o contato só empurra
    return vec2f(next - lambda, next);
}

/// Um passo do atrito (cone de Coulomb isotrópico, estático e dinâmico). `v_t`: a velocidade relativa nas duas
/// tangentes (com o viés da âncora); `mass_t`: a massa efetiva em cada uma; `lambda_t`: o acumulado; `lambda_n`: o
/// impulso normal acumulado; `mu_static` e `mu`: o atrito estático e o dinâmico do par. Enquanto o impulso que prende
/// cabe em μ estático · λₙ, o contato prende; senão escorrega, com μ dinâmico · λₙ. Devolve (o incremento xy, o novo
/// acumulado xy).
fn lcp_friction_step(v_t: vec2f, mass_t: vec2f, lambda_t: vec2f, lambda_n: f32, mu_static: f32, mu: f32) -> vec4f {
    let raw = lambda_t - mass_t * v_t;
    let load = max(lambda_n, 0.0);
    let len = length(raw);
    if (len <= max(mu_static, mu) * load) { return vec4f(raw - lambda_t, raw); }
    let next = raw * (mu * load / max(len, 1e-10));
    return vec4f(next - lambda_t, next);
}

// ── Matemática de contato ────────────────────────────────────────────────────

/// Retorna vetor tangente ortogonal a n, numericamente estável (Frisvad 1/√3).
/// O threshold 1/√3 garante norma pré-normalização ≥ √(2/3) ≈ 0.816 em ambos os ramos.
fn tangent_orthogonal(n: vec3f) -> vec3f {
    if (abs(n.x) > 0.57735f) {
        return normalize(vec3f(n.y, -n.x, 0.0f));
    }
    return normalize(vec3f(0.0f, n.z, -n.y));
}

// Velocidade no ponto de contato: v_cm + ω × r
fn contact_point_velocity(v_cm: vec3f, omega: vec3f, r: vec3f) -> vec3f {
    return v_cm + cross(omega, r);
}

// O produto vetorial como matriz: `gyroscopic_skew(v) * u = v × u`.
fn gyroscopic_skew(v: vec3f) -> mat3x3f {
    return mat3x3f(0.0, v.z, -v.y, -v.z, 0.0, v.x, v.y, -v.x, 0.0);
}

// O termo giroscópico implícito (Catto, "Numerical Methods", GDC 2015; o `computeGyroscopicImpulseImplicit_Body` do
// Bullet): ω₂ resolve I·(ω₂ − ω₁) + h · ω₂ × (I·ω₂) = 0 por um passo de Newton a partir de ω₁. O passo explícito
// (ω₁ − h·I⁻¹·(ω₁ × I·ω₁)) ganha energia a cada passo e, com o giro fora de um eixo principal num corpo de inércias
// muito diferentes, cresce até estourar; o implícito não.
// I — tensor de inércia diagonal (não invertido) nos eixos principais do corpo; ω nos mesmos eixos.
fn gyroscopic_correction(omega: vec3f, I: vec3f, dt: f32) -> vec3f {
    let Iw = I * omega;
    let f = dt * cross(omega, Iw);
    let inertia = mat3x3f(I.x, 0.0, 0.0, 0.0, I.y, 0.0, 0.0, 0.0, I.z);
    let J = inertia + (gyroscopic_skew(omega) * inertia - gyroscopic_skew(Iw)) * dt;
    // O inverso de J pelos produtos vetoriais das colunas (as linhas do inverso, divididas pelo determinante).
    let r0 = cross(J[1], J[2]);
    let r1 = cross(J[2], J[0]);
    let r2 = cross(J[0], J[1]);
    let det = dot(J[0], r0);
    if (abs(det) < 1e-30) { return omega; }
    let solved = vec3f(dot(r0, f), dot(r1, f), dot(r2, f)) / det;
    return omega - solved;
}

// Coeficiente de atrito combinado: √(μA·μB) se ambos > 0, max caso contrário.
fn combine_mu(mu_a: f32, mu_b: f32) -> f32 {
    if (mu_a > 0.0 && mu_b > 0.0) { return sqrt(mu_a * mu_b); }
    return max(mu_a, mu_b);
}
