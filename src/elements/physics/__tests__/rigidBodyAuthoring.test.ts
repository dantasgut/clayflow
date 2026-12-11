import { describe, it, expect } from 'vitest';
import {
    RigidBody,
    invMassOf,
    packMatProps,
    packBodyShape,
    inertiaInv,
    shapeVolume,
} from '../bodies/RigidBody';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { LCPSchema } from '../bodies/schemas/LCPSchema';

describe('RigidBody authoring — invMass (T007)', () => {
    it('mass > 0 → 1/mass', () => {
        expect(invMassOf(2)).toBeCloseTo(0.5);
        expect(invMassOf(1)).toBeCloseTo(1);
    });
    it('mass ausente ou 0 → 0 (cinemático)', () => {
        expect(invMassOf(undefined)).toBe(0);
        expect(invMassOf(0)).toBe(0);
    });
});

describe('RigidBody authoring — matProps ordem canônica (T008)', () => {
    it('mapeia para [restitution, friction, linDamp, angDamp]', () => {
        expect(
            packMatProps({
                restitution: 0.45,
                friction: 0.3,
                linearDamping: 0.05,
                angularDamping: 0.1,
            }),
        ).toEqual([0.45, 0.3, 0.05, 0.1]);
    });
    it('aplica defaults (0.2 / 0.5 / 0.05 / 0.05)', () => {
        expect(packMatProps({})).toEqual([0.2, 0.5, 0.05, 0.05]);
    });
});

describe('RigidBody authoring — body_shape (T009)', () => {
    it('sphere → [0, r, r, r]', () => {
        expect(packBodyShape({ shape: 'sphere', radius: 0.4 })).toEqual([0, 0.4, 0.4, 0.4]);
    });
    it('box → [1, hx, hy, hz]', () => {
        expect(packBodyShape({ shape: 'box', halfExtents: [0.1, 0.2, 0.3] })).toEqual([
            1, 0.1, 0.2, 0.3,
        ]);
    });
});

describe('RigidBody authoring — inertiaInv (T010)', () => {
    it('esfera sólida: I = 2/5·m·r² ⇒ I_inv = 5/(2·m·r²)', () => {
        const m = 2,
            r = 0.5;
        const expected = 1 / ((2 / 5) * m * r * r);
        const inv = inertiaInv(m, { shape: 'sphere', radius: r });
        expect(inv[0]).toBeCloseTo(expected);
        expect(inv[1]).toBeCloseTo(expected);
        expect(inv[2]).toBeCloseTo(expected);
        expect(inv[3]).toBe(0);
    });
    it('caixa: Ix = 1/3·m·(hy²+hz²)', () => {
        const m = 3;
        const inv = inertiaInv(m, { shape: 'box', halfExtents: [0.1, 0.2, 0.3] });
        expect(inv[0]).toBeCloseTo(1 / ((1 / 3) * m * (0.2 * 0.2 + 0.3 * 0.3)));
    });
    it('cinemático (mass 0/undefined) ⇒ [0,0,0,0]', () => {
        expect(inertiaInv(0, { shape: 'sphere', radius: 1 })).toEqual([0, 0, 0, 0]);
        expect(inertiaInv(undefined, { shape: 'box', halfExtents: [1, 1, 1] })).toEqual([
            0, 0, 0, 0,
        ]);
    });
});

describe('RigidBody authoring — equivalência domínio↔cru (T011 / FR-006)', () => {
    it('construtor de domínio produz o mesmo data que a forma crua equivalente', () => {
        const domain = new RigidBody({
            shape: 'sphere',
            position: [-0.4, 4, 0],
            mass: 1,
            radius: 0.4,
            friction: 0.3,
            restitution: 0.45,
        });
        const raw = new RigidBody({
            schema: LCPSchema,
            data: {
                pos: [-0.4, 4, 0, 1],
                rot: [0, 0, 0, 1],
                pos_pred: [-0.4, 4, 0, 0],
                rot_pred: [0, 0, 0, 1],
                I_inv: inertiaInv(1, { shape: 'sphere', radius: 0.4 }),
                mat_props: [0.45, 0.3, 0.05, 0.05],
                body_shape: [0, 0.4, 0.4, 0.4],
                _rb_pad: [0, 0, 0, 0],
            },
        });
        // Mesmo buffer empacotado ⇒ mesmo Resource (sem regressão de pool).
        expect(LCPSchema.pack(domain.data)).toEqual(LCPSchema.pack(raw.data));
    });

    it('pose predita inicial = posição; resistência ao rolamento em _rb_pad.y', () => {
        const body = new RigidBody({
            shape: 'sphere',
            radius: 0.25,
            mass: 0,
            position: [1, -0.5, 2],
            rollingFriction: 0.01,
        });
        expect(body.data.pos_pred).toEqual([1, -0.5, 2, 0]);
        expect(body.data._rb_pad).toEqual([0, 0.01, 0, 0]);
    });

    it('a forma crua continua funcionando (retrocompat)', () => {
        const raw = new RigidBody({ schema: LCPSchema, data: { pos: [0, 0, 0, 0] } });
        expect((raw.data.pos as number[])[3]).toBe(0);
    });
});

describe('RigidBody authoring — validação de domínio (T012 / FR-007)', () => {
    it('massa negativa → erro legível', () => {
        expect(() => new RigidBody({ shape: 'sphere', radius: 1, mass: -1 })).toThrow(/massa/);
    });
    it('radius ≤ 0 → erro', () => {
        expect(() => new RigidBody({ shape: 'sphere', radius: 0 })).toThrow(/radius/);
    });
    it('halfExtents ≤ 0 → erro', () => {
        expect(() => new RigidBody({ shape: 'box', halfExtents: [1, 0, 1] })).toThrow(
            /halfExtents/,
        );
    });
    it('rollingFriction < 0 → erro', () => {
        expect(() => new RigidBody({ shape: 'sphere', radius: 1, rollingFriction: -0.1 })).toThrow(
            /rollingFriction/,
        );
    });
});

describe('RigidBody authoring — composição (colisor + transform auto)', () => {
    it('esfera dinâmica anexa SphereCollider e Transform com a mesma posição', () => {
        const body = new RigidBody({ shape: 'sphere', radius: 0.4, mass: 1, position: [1, 2, 3] });
        const kinds = body.attached.map((c) => c.constructor.name);
        expect(kinds).toContain('SphereCollider');
        expect(kinds).toContain('Transform');
        expect((body.data.pos as number[]).slice(0, 3)).toEqual([1, 2, 3]);
    });
});

describe('formas arredondadas do RigidBody (P8)', () => {
    it('a cápsula é a caixa interna (0, meia altura, 0) com o raio; o colisor é a caixa arredondada', async () => {
        const { RigidBody } = await import('../bodies/RigidBody');
        const { BoxCollider } = await import('../colliders/BoxCollider');
        const body = new RigidBody({ shape: 'capsule', radius: 0.1, halfHeight: 0.2, mass: 2 });
        const d = body.data as { body_shape: number[]; _rb_pad: number[]; I_inv: number[] };
        expect(d.body_shape).toEqual([1, 0, 0.2, 0]);
        expect(d._rb_pad[2]).toBeCloseTo(0.1, 6);
        const collider = body.attached.find(
            (r): r is InstanceType<typeof BoxCollider> => r instanceof BoxCollider,
        )!;
        expect(collider.data.halfExtents).toEqual([0, 0.2, 0, 0.1]);
        // A inércia: em volta do eixo (y) menor que atravessada; atravessada, entre a do cilindro e a de uma vara.
        const [ix, iy, iz] = d.I_inv.map((v) => 1 / v);
        expect(ix).toBeCloseTo(iz!, 9);
        expect(iy!).toBeLessThan(ix!);
        // O cilindro (massa m_c) e as meias esferas (m_s), pelo volume.
        const [r, h, m] = [0.1, 0.2, 2];
        const vc = Math.PI * r * r * 2 * h;
        const vs = (4 / 3) * Math.PI * r ** 3;
        const mc = (m * vc) / (vc + vs);
        const ms = m - mc;
        expect(iy!).toBeCloseTo((mc * r * r) / 2 + (ms * 2 * r * r) / 5, 9);
        expect(ix!).toBeCloseTo(
            mc * ((r * r) / 4 + (h * h) / 3) + ms * ((2 * r * r) / 5 + h * h + (3 * h * r) / 4),
            9,
        );
    });

    it('a caixa com radius guarda o raio de arredondamento no corpo e no colisor; valores inválidos são erro', async () => {
        const { RigidBody } = await import('../bodies/RigidBody');
        const { BoxCollider } = await import('../colliders/BoxCollider');
        const body = new RigidBody({
            shape: 'box',
            halfExtents: [0.1, 0.2, 0.3],
            radius: 0.05,
            mass: 1,
        });
        const d = body.data as { body_shape: number[]; _rb_pad: number[] };
        expect(d.body_shape).toEqual([1, 0.1, 0.2, 0.3]);
        expect(d._rb_pad[2]).toBeCloseTo(0.05, 6);
        const collider = body.attached.find(
            (r): r is InstanceType<typeof BoxCollider> => r instanceof BoxCollider,
        )!;
        expect(collider.data.halfExtents).toEqual([0.1, 0.2, 0.3, 0.05]);
        expect(
            () => new RigidBody({ shape: 'capsule', radius: 0, halfHeight: 0.2, mass: 1 }),
        ).toThrow(/cápsula/);
        expect(
            () =>
                new RigidBody({ shape: 'box', halfExtents: [0.1, 0.1, 0.1], radius: -1, mass: 1 }),
        ).toThrow(/radius/);
        expect(() => new BoxCollider({ radius: -0.1 })).toThrow(/radius/);
    });
});

describe('RigidBody com material mecânico (spec 045, T014)', () => {
    const data = (b: RigidBody): Record<string, number[]> =>
        b.data as unknown as Record<string, number[]>;

    it('volume da forma: esfera, caixa (com o arredondamento) e cápsula', () => {
        expect(shapeVolume({ shape: 'sphere', radius: 0.5 })).toBeCloseTo(
            (4 / 3) * Math.PI * 0.125,
            12,
        );
        expect(shapeVolume({ shape: 'box', halfExtents: [1, 0.5, 0.25] })).toBeCloseTo(1, 12);
        expect(
            shapeVolume({ shape: 'box', halfExtents: [0.4, 0.4, 0.4], radius: 0.1 }),
        ).toBeCloseTo(1, 12);
        expect(shapeVolume({ shape: 'capsule', radius: 0.5, halfHeight: 1 })).toBeCloseTo(
            Math.PI * 0.25 * 2 + (4 / 3) * Math.PI * 0.125,
            12,
        );
    });

    it('sem massa dada: a densidade do material vezes o volume; o atrito, a restituição e o rolamento do material', () => {
        const steel = new MechanicalMaterial({
            ...MechanicalMaterial.STEEL,
            rollingResistance: 0.01,
        });
        const body = new RigidBody({ shape: 'sphere', radius: 0.1, material: steel });
        const mass = 7850 * (4 / 3) * Math.PI * 0.001;
        expect(data(body).pos![3]).toBeCloseTo(1 / mass, 10);
        // A inércia segue a massa derivada: esfera sólida, I = 2/5·m·r².
        expect(data(body).I_inv![0]).toBeCloseTo(5 / (2 * mass * 0.01), 6);
        expect(data(body).mat_props!.slice(0, 2)).toEqual([0.6, 0.6]);
        expect(data(body)._rb_pad![1]).toBe(0.01);
        expect(body.material).toBe(steel);
    });

    it('o que é dado à mão vale sobre o material; massa 0 continua cinemático', () => {
        const rubber = new MechanicalMaterial(MechanicalMaterial.RUBBER);
        const body = new RigidBody({
            shape: 'box',
            halfExtents: [0.5, 0.5, 0.5],
            material: rubber,
            mass: 3,
            friction: 0.1,
        });
        expect(data(body).pos![3]).toBeCloseTo(1 / 3, 12);
        expect(data(body).mat_props!.slice(0, 2)).toEqual([0.8, 0.1]);
        const floor = new RigidBody({
            shape: 'box',
            halfExtents: [5, 0.5, 5],
            material: rubber,
            mass: 0,
        });
        expect(data(floor).pos![3]).toBe(0);
    });

    it('sem material nada muda: massa ausente é cinemático, padrões de antes', () => {
        const body = new RigidBody({ shape: 'sphere', radius: 1 });
        expect(data(body).pos![3]).toBe(0);
        expect(data(body).mat_props).toEqual([0.2, 0.5, 0.05, 0.05]);
        expect(body.material).toBeUndefined();
    });
});
