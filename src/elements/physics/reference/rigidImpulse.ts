// Referência f64 da resposta de um corpo rígido a um impulso com a inércia no mundo (a conta de
// `rigid_inv_inertia_world`, `rigid_generalized_mass` e `gyroscopic_correction` dos WGSL do LCP) e do primeiro impacto
// de uma caixa contra um plano pelo solver LCP (`rb_predict`, `rb_build_lcp`, `rb_solve_lcp`, `rb_lcp_commit`), para o
// teste de unidade e o caso `impact` do smoke `rigidContacts`.
//
// A inércia de um corpo é diagonal nos seus eixos principais (`I_inv`, a diagonal do inverso); no mundo ela é
// I_mundo = R·diag(I)·Rᵀ, R a orientação. A resposta a um impulso P no ponto r (do centro de massa): Δv = P/m e
// Δω = I_mundo⁻¹·(r × P). Aqui há dois caminhos independentes: a forma do kernel, R·(diag(I⁻¹) ⊙ (Rᵀ·v)) pelo
// quatérnio, e a analítica, a matriz I_mundo montada e invertida por cofatores.

import { rotateInverse, type RigidBodyState } from './energy';

export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];
/** Matriz 3×3 por linhas. */
export type Mat3 = readonly [Vec3, Vec3, Vec3];

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const mul = (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];

/** `v` rodado por `q` (x, y, z, w; a conta de `quat_rotate_vec`). */
export function rotate(q: Quat, v: Vec3): Vec3 {
    const qv: Vec3 = [q[0], q[1], q[2]];
    const t = scale(cross(qv, v), 2);
    return add(add(v, scale(t, q[3])), cross(qv, t));
}

/** Quatérnio unitário de rotação `angle` (rad) em torno de `axis`. */
export function quatAxisAngle(axis: Vec3, angle: number): Quat {
    const l = Math.hypot(axis[0], axis[1], axis[2]);
    const s = Math.sin(angle / 2) / l;
    return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

/** Integração da orientação com ω no mundo: normalize(q + ½·(ω ⊗ q)·dt) (a conta de `quat_integrate`). */
export function quatIntegrate(q: Quat, omega: Vec3, dt: number): Quat {
    const h = 0.5 * dt;
    const [x, y, z, w] = q;
    const [ox, oy, oz] = omega;
    const r: [number, number, number, number] = [
        x + h * (ox * w + oy * z - oz * y),
        y + h * (-ox * z + oy * w + oz * x),
        z + h * (ox * y - oy * x + oz * w),
        w + h * (-ox * x - oy * y - oz * z),
    ];
    const l = Math.hypot(...r);
    return l > 1e-7 ? [r[0] / l, r[1] / l, r[2] / l, r[3] / l] : r;
}

/** Momentos principais de uma caixa sólida de massa `mass` e arestas `size` (inteiras): m/12·(b² + c²) etc. */
export function boxInertia(mass: number, size: Vec3): Vec3 {
    const [a, b, c] = size;
    return [
        (mass / 12) * (b * b + c * c),
        (mass / 12) * (a * a + c * c),
        (mass / 12) * (a * a + b * b),
    ];
}

export function matVec(m: Mat3, v: Vec3): Vec3 {
    return [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
}

/** Tensor de inércia no mundo, R·diag(I)·Rᵀ, de momentos principais `inertia`. */
export function worldInertiaMatrix(q: Quat, inertia: Vec3): Mat3 {
    // Σ_k I_k·c_k·c_kᵀ, c_k = R·e_k.
    const [a, b, c] = [rotate(q, X), rotate(q, Y), rotate(q, Z)];
    const [ia, ib, ic] = inertia;
    const e = (i: 0 | 1 | 2, j: 0 | 1 | 2): number =>
        ia * a[i] * a[j] + ib * b[i] * b[j] + ic * c[i] * c[j];
    return [
        [e(0, 0), e(0, 1), e(0, 2)],
        [e(1, 0), e(1, 1), e(1, 2)],
        [e(2, 0), e(2, 1), e(2, 2)],
    ];
}

/** Inversa por cofatores. */
export function inverse3(m: Mat3): Mat3 {
    const [a, b, c] = m;
    const c0 = cross(b, c);
    const c1 = cross(c, a);
    const c2 = cross(a, b);
    const det = dot(a, c0);
    // (cofatores)ᵀ / det: coluna k da inversa = linha k dos cofatores.
    return [
        [c0[0] / det, c1[0] / det, c2[0] / det],
        [c0[1] / det, c1[1] / det, c2[1] / det],
        [c0[2] / det, c1[2] / det, c2[2] / det],
    ];
}

/** I_mundo⁻¹·v na forma do kernel: R·(diag(I⁻¹) ⊙ (Rᵀ·v)) (a conta de `rigid_inv_inertia_world`). */
export function worldInverseInertia(q: Quat, inertiaInv: Vec3, v: Vec3): Vec3 {
    return rotate(q, mul(inertiaInv, rotateInverse(q, v)));
}

/** A forma com o defeito corrigido: I⁻¹ diagonal do corpo multiplicado direto pelo vetor do mundo. */
export function bodyDiagonalUnrotated(inertiaInv: Vec3, v: Vec3): Vec3 {
    return mul(inertiaInv, v);
}

/** Momentos principais a partir da diagonal do inverso (eixo travado, inverso 0, fica 0). */
export function inertiaOf(inertiaInv: Vec3): Vec3 {
    return inertiaInv.map((x) => (x > 0 ? 1 / x : 0)) as unknown as Vec3;
}

/** Corpo para a resposta a um impulso. */
export interface ImpulseBody {
    readonly invMass: number;
    /** Diagonal do inverso da inércia nos eixos do corpo (todos > 0). */
    readonly inertiaInv: Vec3;
    readonly rotation: Quat;
}

/**
 * Resposta analítica a um impulso `p` aplicado no ponto `r` (do centro de massa, mundo): Δv = P/m e
 * Δω = I_mundo⁻¹·(r × P), com I_mundo montada e invertida (caminho independente do quatérnio do kernel).
 */
export function impulseResponse(body: ImpulseBody, r: Vec3, p: Vec3): { dv: Vec3; dw: Vec3 } {
    const iw = worldInertiaMatrix(body.rotation, inertiaOf(body.inertiaInv));
    return { dv: scale(p, body.invMass), dw: matVec(inverse3(iw), cross(r, p)) };
}

/** Massa generalizada inv_m + (r×n)·I_mundo⁻¹·(r×n) (a conta de `rigid_generalized_mass`). */
export function generalizedMass(
    r: Vec3,
    n: Vec3,
    invMass: number,
    inertiaInv: Vec3,
    q: Quat,
): number {
    const rxn = cross(r, n);
    return invMass + dot(rxn, worldInverseInertia(q, inertiaInv, rxn));
}

/** Passos de Newton do ponto médio giroscópico (`RB_GYRO_NEWTON_STEPS`). */
export const GYRO_NEWTON_STEPS = 3;

/** Matriz por colunas → por linhas. */
const fromColumns = (c0: Vec3, c1: Vec3, c2: Vec3): Mat3 => [
    [c0[0], c1[0], c2[0]],
    [c0[1], c1[1], c2[1]],
    [c0[2], c1[2], c2[2]],
];

/**
 * Termo giroscópico nos eixos do corpo pela regra do ponto médio implícita (a conta de `gyroscopic_correction`):
 * f(ω') = I·(ω' − ω) + dt·m × (I·m), m = (ω + ω')/2, `steps` passos de Newton com J = I + dt/2·([m]×·I − [I·m]×); só a
 * correção volta ao mundo.
 */
export function gyroscopicStep(
    q: Quat,
    omega: Vec3,
    inertia: Vec3,
    dt: number,
    steps = GYRO_NEWTON_STEPS,
): Vec3 {
    const w = rotateInverse(q, omega);
    let x: Vec3 = w;
    for (let k = 0; k < steps; k++) {
        const m = scale(add(x, w), 0.5);
        const im = mul(inertia, m);
        const f = add(mul(inertia, sub(x, w)), scale(cross(m, im), dt));
        const col = (axis: Vec3, ik: number): Vec3 =>
            add(scale(axis, ik), scale(cross(sub(scale(m, ik), im), axis), 0.5 * dt));
        const j = fromColumns(col(X, inertia[0]), col(Y, inertia[1]), col(Z, inertia[2]));
        x = sub(x, matVec(inverse3(j), f));
    }
    return add(omega, rotate(q, sub(x, w)));
}

/**
 * O mesmo ponto médio montado no mundo, com a inércia do mundo I_m: f(ω') = I_m·(ω' − ω) + dt·m × (I_m·m), coluna k de
 * J = I_m·e_k + dt/2·(m × (I_m·e_k) − (I_m·m) × e_k). Igual ao do corpo pela equivariância do produto vetorial à
 * rotação (verificação independente).
 */
export function gyroscopicStepWorld(
    q: Quat,
    omega: Vec3,
    inertia: Vec3,
    dt: number,
    steps = GYRO_NEWTON_STEPS,
): Vec3 {
    const im = worldInertiaMatrix(q, inertia);
    let x: Vec3 = omega;
    for (let k = 0; k < steps; k++) {
        const m = scale(add(x, omega), 0.5);
        const imm = matVec(im, m);
        const f = add(matVec(im, sub(x, omega)), scale(cross(m, imm), dt));
        const col = (axis: Vec3): Vec3 => {
            const ik = matVec(im, axis);
            return add(ik, scale(sub(cross(m, ik), cross(imm, axis)), 0.5 * dt));
        };
        x = sub(x, matVec(inverse3(fromColumns(col(X), col(Y), col(Z))), f));
    }
    return x;
}

/** Os parâmetros do LCP que o primeiro impacto usa (os de `LCPFlow.writeParams` e os do corpo). */
export interface ImpactParams {
    /** Passo de física (s). */
    readonly dt: number;
    readonly substeps: number;
    readonly penetrationSlop: number;
    readonly restitutionThreshold: number;
    /** Amortecimento do commit (`rb_params.linear_damping`/`angular_damping`). */
    readonly linearDamping: number;
    readonly angularDamping: number;
    /** Amortecimento do corpo na predição (`mat_props.z`/`.w`). */
    readonly bodyLinearDamping: number;
    readonly bodyAngularDamping: number;
    readonly restitution: number;
}

/** Pose predita de um passo (`rb_predict` sem gravidade): ω do passo giroscópico, posição e orientação preditas. */
export function predictPose(
    s: RigidBodyState,
    p: ImpactParams,
): { omega: Vec3; position: Vec3; rotation: Quat } {
    const omega = gyroscopicStep(s.rotation, s.omega, safeInertia(s.inertiaInv), p.dt);
    const position = add(
        s.position,
        scale(s.velocity, Math.exp(-p.bodyLinearDamping * p.dt) * p.dt),
    );
    const rotation = quatIntegrate(
        s.rotation,
        scale(omega, Math.exp(-p.bodyAngularDamping * p.dt)),
        p.dt,
    );
    return { omega, position, rotation };
}

/** I com o eixo travado como 10⁶ (o `I_safe` de `rb_predict`). */
function safeInertia(inertiaInv: Vec3): Vec3 {
    return inertiaInv.map((x) => (x > 1e-12 ? 1 / x : 1e6)) as unknown as Vec3;
}

/** Os oito cantos de uma caixa de meias-arestas `half` na pose dada (a ordem de `box_corners_world`). */
export function boxCorners(position: Vec3, rotation: Quat, half: Vec3): Vec3[] {
    const out: Vec3[] = [];
    for (let k = 0; k < 8; k++) {
        const local: Vec3 = [
            (k & 1 ? 1 : -1) * half[0],
            (k & 2 ? 1 : -1) * half[1],
            (k & 4 ? 1 : -1) * half[2],
        ];
        out.push(add(position, rotate(rotation, local)));
    }
    return out;
}

/** Primeiro impacto: o canto, o impulso e o estado depois do passo. */
export interface ImpactResult {
    readonly corner: number;
    /** Profundidade efetiva do contato (≥ −folga: sem viés de Baumgarte). */
    readonly depth: number;
    /** Do centro de massa predito ao ponto de contato. */
    readonly r: Vec3;
    /** Velocidade normal do ponto antes e depois do impulso. */
    readonly normalSpeedBefore: number;
    readonly normalSpeedAfter: number;
    readonly lambda: number;
    readonly dv: Vec3;
    readonly dw: Vec3;
    /** Velocidade e velocidade angular depois do passo (com o amortecimento do commit). */
    readonly velocity: Vec3;
    readonly omega: Vec3;
}

/**
 * O passo do primeiro impacto de uma caixa (sem gravidade nem atrito) contra o plano n·x = `offset`, pelo LCP do
 * motor: a pose predita de `rb_predict`; os cantos que penetram ou vão penetrar no substep (`contact_depth`, contato
 * preditivo); com um só canto, sem viés de Baumgarte (profundidade ≥ −folga) e com restituição (velocidade normal
 * abaixo de −limiar), o PGS do primeiro substep dá λ = −(1 + e)·v_n/K exato (K pela inércia no mundo); nos seguintes o
 * ponto já se afasta e o impulso volta a zero (o warm start é desfeito pela projeção λ ≥ 0). Depois do passo, o commit
 * multiplica as velocidades por max(1 − k·dt, 0). Lança erro se o caso sai dessas condições.
 */
export function boxPlaneImpact(
    s: RigidBodyState,
    half: Vec3,
    normal: Vec3,
    offset: number,
    p: ImpactParams,
): ImpactResult {
    const pred = predictPose(s, p);
    const dtSub = p.dt / p.substeps;
    const corners = boxCorners(pred.position, pred.rotation, half);
    const hits: { k: number; corner: Vec3; depth: number }[] = [];
    corners.forEach((c, k) => {
        const d = dot(c, normal) - offset;
        const vTest = add(s.velocity, cross(pred.omega, sub(c, pred.position)));
        const spec = d + dot(vTest, normal) * dtSub;
        if (d >= 0 && spec >= 0) return;
        hits.push({ k, corner: c, depth: d >= 0 ? spec : d });
    });
    const [hit] = hits;
    if (hits.length !== 1 || hit === undefined)
        throw new Error(`impacto com ${hits.length} cantos (esperado 1)`);
    const { k, corner, depth } = hit;
    if (depth < -p.penetrationSlop)
        throw new Error(`profundidade ${depth} além da folga: viés de Baumgarte`);
    const point = sub(corner, scale(normal, depth));
    const r = sub(point, pred.position);
    const vn = dot(add(s.velocity, cross(pred.omega, r)), normal);
    if (!(vn < -p.restitutionThreshold)) throw new Error(`velocidade normal ${vn} sem restituição`);
    const body: ImpulseBody = {
        invMass: s.invMass,
        inertiaInv: s.inertiaInv,
        rotation: pred.rotation,
    };
    // K analítica pela resposta a um impulso unitário na normal: n·(Δv + Δω × r).
    const unit = impulseResponse(body, r, normal);
    const k1 = dot(add(unit.dv, cross(unit.dw, r)), normal);
    const lambda = (-(1 + p.restitution) * vn) / k1;
    const { dv, dw } = impulseResponse(body, r, scale(normal, lambda));
    const v1 = add(s.velocity, dv);
    const w1 = add(pred.omega, dw);
    const vnAfter = dot(add(v1, cross(w1, r)), normal);
    if (!(vnAfter > 0)) throw new Error(`o ponto não se afasta depois do impulso (${vnAfter})`);
    const fl = Math.max(1 - p.linearDamping * p.dt, 0);
    const fa = Math.max(1 - p.angularDamping * p.dt, 0);
    return {
        corner: k,
        depth,
        r,
        normalSpeedBefore: vn,
        normalSpeedAfter: vnAfter,
        lambda,
        dv,
        dw,
        velocity: scale(v1, fl),
        omega: scale(w1, fa),
    };
}

/** Estado depois de um passo livre (sem contato nem gravidade): `rb_predict` e `rb_lcp_commit`. */
export function freeStep(s: RigidBodyState, p: ImpactParams): RigidBodyState {
    const pred = predictPose(s, p);
    const fl = Math.max(1 - p.linearDamping * p.dt, 0);
    const fa = Math.max(1 - p.angularDamping * p.dt, 0);
    const velocity = scale(s.velocity, fl);
    const omega = scale(pred.omega, fa);
    return {
        ...s,
        velocity,
        omega,
        position: add(s.position, scale(velocity, p.dt)),
        rotation: quatIntegrate(s.rotation, omega, p.dt),
    };
}

/**
 * O estado `s` deslocado na normal `+y` (plano y = 0) para que, depois de um passo livre, o canto mais baixo da pose
 * predita do passo seguinte fique a `depth` (negativo: penetrando) — o impacto cai no segundo passo. A dinâmica livre
 * não depende da translação, então o deslocamento é exato.
 */
export function placeForImpact(
    s: RigidBodyState,
    half: Vec3,
    p: ImpactParams,
    depth: number,
): RigidBodyState {
    const pred = predictPose(freeStep(s, p), p);
    const lowest = Math.min(...boxCorners(pred.position, pred.rotation, half).map((c) => c[1]));
    return { ...s, position: [s.position[0], s.position[1] + depth - lowest, s.position[2]] };
}
