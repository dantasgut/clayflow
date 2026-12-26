import { describe, expect, it } from 'vitest';
import { bodyEnergy, rotateInverse, type RigidBodyState } from '../energy';
import {
    bodyDiagonalUnrotated,
    boxInertia,
    boxPlaneImpact,
    cross,
    dot,
    freeStep,
    generalizedMass,
    gyroscopicStep,
    gyroscopicStepWorld,
    impulseResponse,
    matVec,
    placeForImpact,
    predictPose,
    quatAxisAngle,
    quatIntegrate,
    rotate,
    worldInertiaMatrix,
    worldInverseInertia,
    type ImpactParams,
    type Vec3,
} from '../rigidImpulse';

// Inércia no mundo: I_mundo⁻¹ = R·diag(I⁻¹)·Rᵀ. Caixa 1×2×4 m de 3 kg girada 0,9 rad em torno de (1, 2, 3). Erros em
// f64, relativos à norma do vetor esperado.

const MASS = 3;
const HALF: Vec3 = [0.5, 1, 2];
const INERTIA = boxInertia(MASS, [1, 2, 4]);
const INV: Vec3 = [1 / INERTIA[0], 1 / INERTIA[1], 1 / INERTIA[2]];
const Q = quatAxisAngle([1, 2, 3], 0.9);
const BODY = { invMass: 1 / MASS, inertiaInv: INV, rotation: Q };

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
const relErr = (a: Vec3, b: Vec3): number =>
    norm([a[0] - b[0], a[1] - b[1], a[2] - b[2]]) / norm(b);
const pointVelocity = (v: Vec3, w: Vec3, r: Vec3): Vec3 => add(v, cross(w, r));

/** Um canto da caixa, do centro de massa, no mundo. */
const CORNER = rotate(Q, [HALF[0], -HALF[1], HALF[2]]);

describe('resposta a impulso com a inércia no mundo (f64)', () => {
    it('caixa 1×2×4: momentos m/12·(b² + c²)', () => {
        expect(INERTIA[0]).toBeCloseTo((3 / 12) * 20, 14);
        expect(INERTIA[1]).toBeCloseTo((3 / 12) * 17, 14);
        expect(INERTIA[2]).toBeCloseTo((3 / 12) * 5, 14);
    });

    it('impulso num canto: a forma do kernel R·(I⁻¹ ⊙ Rᵀ·v) = (R·diag(I)·Rᵀ)⁻¹·v, e I_mundo·Δω = r × P', () => {
        const p: Vec3 = [0.4, 2.5, -0.8];
        const analytic = impulseResponse(BODY, CORNER, p);
        const kernel = worldInverseInertia(Q, INV, cross(CORNER, p));
        expect(relErr(kernel, analytic.dw)).toBeLessThan(1e-14);
        // O momento angular entregue é exatamente r × P; o linear, P.
        const l = matVec(worldInertiaMatrix(Q, INERTIA), analytic.dw);
        expect(relErr(l, cross(CORNER, p))).toBeLessThan(1e-14);
        expect(relErr(analytic.dv, [p[0] / MASS, p[1] / MASS, p[2] / MASS])).toBeLessThan(1e-15);
        // A forma com o defeito (I⁻¹ do corpo direto no vetor do mundo) erra muito numa caixa não cúbica girada.
        const wrong = bodyDiagonalUnrotated(INV, cross(CORNER, p));
        expect(relErr(wrong, analytic.dw)).toBeGreaterThan(0.1);
    });

    it('esfera e cubo (inércia isotrópica): a rotação não muda nada', () => {
        const iso: Vec3 = [0.7, 0.7, 0.7];
        const v: Vec3 = [1.1, -0.3, 2.2];
        expect(relErr(worldInverseInertia(Q, iso, v), bodyDiagonalUnrotated(iso, v))).toBeLessThan(
            1e-15,
        );
    });

    it('massa generalizada = resposta normal do ponto a um impulso unitário, n·(Δv + Δω × r)', () => {
        const l = Math.hypot(0.3, 1, 0.2);
        const n: Vec3 = [0.3 / l, 1 / l, 0.2 / l];
        const k = generalizedMass(CORNER, n, 1 / MASS, INV, Q);
        const u = impulseResponse(BODY, CORNER, n);
        const k1 = dot(pointVelocity(u.dv, u.dw, CORNER), n);
        expect(Math.abs(k - k1) / k1).toBeLessThan(1e-14);
    });

    it('choque elástico (e = 1) sem atrito conserva a energia cinética só com a inércia no mundo', () => {
        const state: RigidBodyState = {
            invMass: 1 / MASS,
            position: [0, 0, 0],
            velocity: [0.4, -2.5, -0.2],
            omega: [0.5, -0.3, 0.8],
            rotation: Q,
            inertiaInv: INV,
        };
        const n: Vec3 = [0, 1, 0];
        const vn = dot(pointVelocity(state.velocity, state.omega, CORNER), n);
        // A energia pelo caminho do corpo (ω levado ao corpo, ½·Σ I_k·ω_k²), independente da inércia no mundo.
        const kinetic = (dv: Vec3, dw: Vec3): number =>
            bodyEnergy(
                { ...state, velocity: add(state.velocity, dv), omega: add(state.omega, dw) },
                [0, 0, 0],
            ).kinetic;
        const e0 = kinetic([0, 0, 0], [0, 0, 0]);
        const lam = (-2 * vn) / generalizedMass(CORNER, n, 1 / MASS, INV, Q);
        const ok = impulseResponse(BODY, CORNER, [0, lam, 0]);
        expect(Math.abs(kinetic(ok.dv, ok.dw) - e0) / e0).toBeLessThan(1e-14);
        // Com o defeito (K e Δω pela diagonal do corpo sem rotação) a energia não fecha.
        const rxn = cross(CORNER, n);
        const lamW = (-2 * vn) / (1 / MASS + dot(rxn, bodyDiagonalUnrotated(INV, rxn)));
        const eW = kinetic(
            [0, lamW / MASS, 0],
            bodyDiagonalUnrotated(INV, cross(CORNER, [0, lamW, 0])),
        );
        expect(Math.abs(eW - e0) / e0).toBeGreaterThan(1e-2);
    });
});

describe('passo giroscópico pelo ponto médio implícito (f64)', () => {
    it('no corpo = no mundo (equivariância); isotrópico não muda ω', () => {
        const w: Vec3 = [0.7, 4.1, -1.3];
        const a = gyroscopicStep(Q, w, INERTIA, 1 / 60);
        const b = gyroscopicStepWorld(Q, w, INERTIA, 1 / 60);
        expect(relErr(a, b)).toBeLessThan(1e-14);
        expect(relErr(gyroscopicStep(Q, w, [2, 2, 2], 1 / 60), w)).toBeLessThan(1e-15);
    });

    it('consistente com a equação de Euler: a diferença para o passo de primeira ordem cai com dt²', () => {
        // Δω a primeira ordem: −I_m⁻¹·(ω × I_m·ω)·dt.
        const w: Vec3 = [0.7, 4.1, -1.3];
        const rate = worldInverseInertia(
            Q,
            INV,
            cross(w, matVec(worldInertiaMatrix(Q, INERTIA), w)),
        );
        const gap = (dt: number): number =>
            norm(
                add(gyroscopicStep(Q, w, INERTIA, dt), [
                    rate[0] * dt - w[0],
                    rate[1] * dt - w[1],
                    rate[2] * dt - w[2],
                ]),
            );
        const ratio = gap(1e-3) / gap(5e-4);
        expect(ratio).toBeGreaterThan(3.9);
        expect(ratio).toBeLessThan(4.1);
    });

    it('giro livre perto do eixo intermediário (Dzhanibekov): vira e conserva a energia', () => {
        // 20 s a 60 Hz sem amortecimento, ω quase todo no eixo intermediário (y, I = 4,25 kg·m²).
        let q = Q;
        let w = rotate(q, [0.05, 5, 0.05]);
        const energy = (): number => 0.5 * dot(w, matVec(worldInertiaMatrix(q, INERTIA), w));
        const e0 = energy();
        let worst = 0;
        let flipped = false;
        for (let i = 0; i < 1200; i++) {
            w = gyroscopicStep(q, w, INERTIA, 1 / 60);
            q = quatIntegrate(q, w, 1 / 60);
            worst = Math.max(worst, Math.abs(energy() / e0 - 1));
            if (rotateInverse(q, w)[1] < 0) flipped = true;
        }
        console.log(
            `giroscópico (ponto médio, 20 s): maior |ΔE|/E ${worst.toExponential(2)}, virou ${flipped}`,
        );
        expect(flipped).toBe(true);
        expect(worst).toBeLessThan(1e-12);
    });
});

describe('primeiro impacto da caixa 1×2×4 girada contra o plano y = 0 (f64; o caso `impact` do smoke)', () => {
    const params: ImpactParams = {
        dt: 1 / 60,
        substeps: 4,
        penetrationSlop: 0.005,
        restitutionThreshold: 0.5,
        linearDamping: 0.1,
        angularDamping: 0.1,
        bodyLinearDamping: 0,
        bodyAngularDamping: 0,
        restitution: 0.5,
    };
    const start = placeForImpact(
        {
            invMass: 1 / MASS,
            position: [0, 3, 0],
            velocity: [0.4, -2.5, -0.2],
            omega: [0.5, -0.3, 0.8],
            rotation: Q,
            inertiaInv: INV,
        },
        HALF,
        params,
        -0.002,
    );

    it('passo 1 sem contato; passo 2 com um canto, sem Baumgarte, e o ponto sai a −e·v_n', () => {
        expect(() => boxPlaneImpact(start, HALF, [0, 1, 0], 0, params)).toThrow(/0 cantos/);
        const s1 = freeStep(start, params);
        const hit = boxPlaneImpact(s1, HALF, [0, 1, 0], 0, params);
        expect(hit.depth).toBeCloseTo(-0.002, 12);
        expect(hit.normalSpeedAfter / -hit.normalSpeedBefore).toBeCloseTo(params.restitution, 12);
        // Δω pela inércia no mundo da pose predita: I_mundo·Δω = r × λn.
        const im = worldInertiaMatrix(predictPose(s1, params).rotation, INERTIA);
        expect(relErr(matVec(im, hit.dw), cross(hit.r, [0, hit.lambda, 0]))).toBeLessThan(1e-13);
        // O defeito daria outro Δω.
        const wrong = bodyDiagonalUnrotated(INV, cross(hit.r, [0, hit.lambda, 0]));
        console.log(
            `impacto: canto ${hit.corner}, r ${hit.r.map((x) => x.toFixed(4)).join(', ')}, v_n ${hit.normalSpeedBefore.toFixed(4)} → ${hit.normalSpeedAfter.toFixed(4)} m/s, λ ${hit.lambda.toFixed(5)} N·s, Δv ${hit.dv.map((x) => x.toFixed(5)).join(', ')}, Δω ${hit.dw.map((x) => x.toFixed(5)).join(', ')} (a forma com o defeito: ${wrong.map((x) => x.toFixed(5)).join(', ')}, erro ${(relErr(wrong, hit.dw) * 100).toFixed(1)} %)`,
        );
        expect(relErr(wrong, hit.dw)).toBeGreaterThan(0.1);
    });
});
