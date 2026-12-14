import { describe, it, expect } from 'vitest';
import { RigidBody, invMassOf, packMatProps, inertiaInv, shapeVolume } from '../bodies/RigidBody';
import { combineRules, MechanicalMaterial } from '../material/MechanicalMaterial';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import {
    partMass,
    principalAxes,
    rotate,
    shapeMass,
    trianglesMass,
} from '../bodies/massProperties';
import { MeshCollider } from '../colliders/MeshCollider';
import { CompoundCollider } from '../colliders/CompoundCollider';
import { ConeCollider } from '../colliders/ConeCollider';
import { ConvexCollider } from '../colliders/ConvexCollider';
import { CylinderCollider } from '../colliders/CylinderCollider';
import { Transform } from '../../scene/Transform';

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
    it('aplica defaults (0.2 / 0.5 / 0.1 / 0.1: o amortecimento por segundo)', () => {
        expect(packMatProps({})).toEqual([0.2, 0.5, 0.1, 0.1]);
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
                mat_props: [0.45, 0.3, 0.1, 0.1],
                // O atrito estático (sem um declarado, o dinâmico).
                _rb_pad: [0, 0, 0.3, combineRules(undefined)],
            },
        });
        // Mesmo buffer empacotado ⇒ mesmo Resource (sem regressão de pool). O slot do pedido ao sono é uma referência ao
        // recurso do pedido de cada corpo (spec 045, T047), que a C2 troca pelo slot: fora da comparação.
        const packed = (data: Record<string, unknown>): Uint8Array =>
            LCPSchema.pack({ ...data, sleep_control: 0 });
        expect(packed(domain.data)).toEqual(packed(raw.data));
    });

    it('pose predita inicial = posição; resistência ao rolamento em _rb_pad.y, atrito estático em .z', () => {
        const body = new RigidBody({
            shape: 'sphere',
            radius: 0.25,
            mass: 0,
            position: [1, -0.5, 2],
            rollingFriction: 0.01,
        });
        expect(body.data.pos_pred).toEqual([1, -0.5, 2, 0]);
        expect(body.data._rb_pad).toEqual([0, 0.01, 0.5, combineRules(undefined)]);
        const sticky = new RigidBody({
            shape: 'sphere',
            radius: 0.25,
            friction: 0.4,
            staticFriction: 0.7,
        });
        expect((sticky.data._rb_pad as number[])[2]).toBeCloseTo(0.7, 12);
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
    it('a cápsula anexa o colisor de cápsula, com a meia altura e o raio', async () => {
        const { RigidBody } = await import('../bodies/RigidBody');
        const { CapsuleCollider } = await import('../colliders/CapsuleCollider');
        const body = new RigidBody({ shape: 'capsule', radius: 0.1, halfHeight: 0.2, mass: 2 });
        const d = body.data as { inertia_axes: number[]; com: number[]; I_inv: number[] };
        // Os eixos principais são os da forma e o centro de massa é a origem dela.
        expect(d.inertia_axes).toEqual([0, 0, 0, 0]);
        expect(d.com).toEqual([0, 0, 0, 0]);
        const collider = body.attached.find(
            (r): r is InstanceType<typeof CapsuleCollider> => r instanceof CapsuleCollider,
        )!;
        expect(collider.data.dims).toEqual([0.2, 0.1, 0, 0]);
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

    it('a caixa com radius guarda o raio de arredondamento no colisor; valores inválidos são erro', async () => {
        const { RigidBody } = await import('../bodies/RigidBody');
        const { BoxCollider } = await import('../colliders/BoxCollider');
        const body = new RigidBody({
            shape: 'box',
            halfExtents: [0.1, 0.2, 0.3],
            radius: 0.05,
            mass: 1,
        });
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
        expect(data(body).mat_props).toEqual([0.2, 0.5, 0.1, 0.1]);
        expect(body.material).toBeUndefined();
    });
});

describe('formas do RigidBody pelos colisores (spec 046, T041)', () => {
    const data = (b: RigidBody): Record<string, number[]> =>
        b.data as unknown as Record<string, number[]>;

    it('cilindro: o colisor de cilindro; Iy = m·r²/2, Ix = m·(r²/4 + h²/3)', () => {
        const [r, h, m] = [0.3, 0.5, 4];
        const body = new RigidBody({ shape: 'cylinder', radius: r, halfHeight: h, mass: m });
        expect(body.attached.some((c) => c instanceof CylinderCollider)).toBe(true);
        const [ix, iy, iz] = data(body).I_inv!.map((v) => 1 / v);
        expect(iy).toBeCloseTo((m * r * r) / 2, 12);
        expect(ix).toBeCloseTo(m * ((r * r) / 4 + (h * h) / 3), 12);
        expect(iz).toBeCloseTo(ix!, 12);
        expect(shapeVolume({ shape: 'cylinder', radius: r, halfHeight: h })).toBeCloseTo(
            Math.PI * r * r * 2 * h,
            12,
        );
    });

    it('cone: o centro de massa a um quarto da altura acima da base — a posição do corpo é a dele, e o colisor fica a partir dele', () => {
        const [r, h, m] = [0.4, 0.6, 3];
        const body = new RigidBody({
            shape: 'cone',
            radius: r,
            halfHeight: h,
            mass: m,
            position: [1, 2, 3],
        });
        const d = data(body);
        expect(d.com!.slice(0, 3)).toEqual([0, -h / 2, 0]);
        // A origem da forma em (1, 2, 3): o centro de massa meia meia-altura abaixo.
        expect(d.pos![1]).toBeCloseTo(2 - h / 2, 12);
        const cone = body.attached.find((c): c is ConeCollider => c instanceof ConeCollider)!;
        expect(cone.data.center.slice(0, 3)).toEqual([0, h / 2, 0]);
        // A entidade fica na origem da forma.
        const transform = body.attached.find((c): c is Transform => c instanceof Transform)!;
        expect((transform.data.position as number[]).slice(0, 3)).toEqual([1, 2, 3]);
        const [ix, iy] = d.I_inv!.map((v) => 1 / v);
        expect(iy).toBeCloseTo((3 * m * r * r) / 10, 12);
        expect(ix).toBeCloseTo(m * ((3 * r * r) / 20 + (3 * (2 * h) ** 2) / 80), 12);
        expect(shapeVolume({ shape: 'cone', radius: r, halfHeight: h })).toBeCloseTo(
            (Math.PI * r * r * 2 * h) / 3,
            12,
        );
    });

    it('casco convexo: o de um cubo tem o volume e a inércia da caixa; o deslocado, o centro de massa no meio dele', () => {
        const cube = (c: number, half: number): number[] => {
            const out: number[] = [];
            for (const x of [-1, 1])
                for (const y of [-1, 1])
                    for (const z of [-1, 1]) out.push(c + x * half, y * half, z * half);
            return out;
        };
        const mass = partMass({ shape: 'convex', points: cube(0, 0.5) });
        const box = partMass({ shape: 'box', halfExtents: [0.5, 0.5, 0.5] });
        expect(mass.volume).toBeCloseTo(box.volume, 12);
        for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++)
                expect(mass.inertia[i]![j]).toBeCloseTo(box.inertia[i]![j]!, 12);
        const body = new RigidBody({ shape: 'convex', points: cube(2, 0.5), mass: 1 });
        expect(data(body).com![0]).toBeCloseTo(2, 12);
        expect(data(body).pos![0]).toBeCloseTo(2, 12);
        const hull = body.attached.find((c): c is ConvexCollider => c instanceof ConvexCollider)!;
        // O casco fica em volta do centro de massa (a origem do corpo no solver).
        expect(hull.data.center[0]).toBeCloseTo(0, 12);
    });

    it('casco sem simetria: os eixos principais reconstroem o tensor (R · diag · Rᵀ) e são uma rotação', () => {
        const points = [0, 0, 0, 1, 0, 0, 0.2, 0.7, 0, 0.3, 0.1, 0.5, 0.9, 0.8, 0.4];
        const { inertia } = partMass({ shape: 'convex', points });
        const { moments, axes } = principalAxes(inertia);
        expect(Math.hypot(...axes)).toBeCloseTo(1, 12);
        expect(axes[3]).toBeGreaterThanOrEqual(0);
        expect(moments.every((m) => m > 0)).toBe(true);
        // I · (eixo k) = momento k · (eixo k).
        for (let k = 0; k < 3; k++) {
            const unit: [number, number, number] = [0, 0, 0];
            unit[k] = 1;
            const axis = rotate(axes, unit);
            for (let i = 0; i < 3; i++) {
                const applied =
                    inertia[i]![0]! * axis[0]
                    + inertia[i]![1]! * axis[1]
                    + inertia[i]![2]! * axis[2];
                expect(applied).toBeCloseTo(moments[k]! * axis[i]!, 10);
            }
        }
        const body = new RigidBody({ shape: 'convex', points, mass: 2 });
        const d = data(body);
        expect(d.inertia_axes!.slice(0, 3)).toEqual([axes[0], axes[1], axes[2]]);
        expect(d.I_inv![0]).toBeCloseTo(1 / (2 * moments[0]), 9);
    });

    it('composição: dois pesos iguais numa barra — o centro de massa no meio e a inércia pelos eixos paralelos', () => {
        const [r, d, m] = [0.1, 0.5, 2];
        const body = new RigidBody({
            shape: 'compound',
            mass: m,
            parts: [
                { shape: 'sphere', radius: r, center: [-d, 0, 0] },
                { shape: 'sphere', radius: r, center: [d, 0, 0] },
            ],
        });
        const data0 = data(body);
        expect(data0.com!.slice(0, 3)).toEqual([0, 0, 0]);
        const own = (2 / 5) * r * r;
        const [ix, iy, iz] = data0.I_inv!.map((v) => 1 / v);
        expect(ix).toBeCloseTo(m * own, 12);
        expect(iy).toBeCloseTo(m * (own + d * d), 12);
        expect(iz).toBeCloseTo(iy!, 12);
        const compound = body.attached.find(
            (c): c is CompoundCollider => c instanceof CompoundCollider,
        )!;
        expect(compound.shapes.map((s) => s.center[0])).toEqual([-d, d]);
        // Pesos diferentes: o centro de massa vai para o maior, e as filhas ficam a partir dele.
        const uneven = new RigidBody({
            shape: 'compound',
            mass: 1,
            parts: [
                { shape: 'sphere', radius: 0.1, center: [0, 0, 0] },
                { shape: 'sphere', radius: 0.2, center: [0.9, 0, 0] },
            ],
        });
        expect(data(uneven).com![0]).toBeCloseTo(0.8, 12);
        const parts = uneven.attached.find(
            (c): c is CompoundCollider => c instanceof CompoundCollider,
        )!;
        expect(parts.shapes[0]!.center[0]).toBeCloseTo(-0.8, 12);
        expect(parts.shapes[1]!.center[0]).toBeCloseTo(0.1, 12);
    });

    it('valores inválidos são erro', () => {
        expect(() => new RigidBody({ shape: 'cylinder', radius: 0, halfHeight: 1 })).toThrow(
            /cilindro/,
        );
        expect(() => new RigidBody({ shape: 'convex', points: [0, 0, 0] })).toThrow(/casco/);
        expect(() => new RigidBody({ shape: 'compound', parts: [] })).toThrow(/composição/);
    });
});

/** Um cubo fechado `[x0, x1] × [y0, y1] × [z0, z1]` (12 triângulos com a face de fora anti-horária). */
function boxTriangles(lo: [number, number, number], hi: [number, number, number]): number[] {
    const v = (i: number, j: number, k: number): number[] => [
        [lo[0], hi[0]][i]!,
        [lo[1], hi[1]][j]!,
        [lo[2], hi[2]][k]!,
    ];
    const quad = (a: number[], b: number[], c: number[], d: number[]): number[] => [
        ...a,
        ...b,
        ...c,
        ...a,
        ...c,
        ...d,
    ];
    return [
        ...quad(v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)),
        ...quad(v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)),
        ...quad(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)),
        ...quad(v(0, 1, 0), v(0, 1, 1), v(1, 1, 1), v(1, 1, 0)),
        ...quad(v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)),
        ...quad(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)),
    ];
}

describe('RigidBody — a forma de malha (spec 046, T076)', () => {
    it('a massa de um cubo fechado é a da caixa', () => {
        const m = trianglesMass(boxTriangles([-0.5, -1, -0.25], [0.5, 1, 0.25]));
        const box = partMass({ shape: 'box', halfExtents: [0.5, 1, 0.25] });
        expect(m.volume).toBeCloseTo(box.volume, 10);
        expect(m.com[0]).toBeCloseTo(0, 10);
        for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++)
                expect(m.inertia[i]![j]!).toBeCloseTo(box.inertia[i]![j]!, 10);
    });

    it('a malha côncava (um L) soma as duas caixas que a formam, com o centro de massa entre elas', () => {
        // O L: [0, 2] × [0, 1] × [0, 1] mais [0, 1] × [1, 2] × [0, 1].
        const a = trianglesMass(boxTriangles([0, 0, 0], [2, 1, 1]));
        const b = trianglesMass(boxTriangles([0, 1, 0], [1, 2, 1]));
        // As duas caixas juntas (as faces que se tocam se cancelam na soma dos tetraedros).
        const both = trianglesMass([
            ...boxTriangles([0, 0, 0], [2, 1, 1]),
            ...boxTriangles([0, 1, 0], [1, 2, 1]),
        ]);
        expect(both.volume).toBeCloseTo(a.volume + b.volume, 10);
        expect(both.com[0]).toBeCloseTo(
            (a.volume * a.com[0] + b.volume * b.com[0]) / (a.volume + b.volume),
            10,
        );
        expect(both.com[1]).toBeCloseTo(
            (a.volume * a.com[1] + b.volume * b.com[1]) / (a.volume + b.volume),
            10,
        );
    });

    it('o corpo de malha tem o colisor de malha pelos triângulos e a massa pelo volume', () => {
        const triangles = boxTriangles([-0.1, 0, -0.1], [0.1, 0.4, 0.1]);
        const body = new RigidBody({ shape: 'mesh', triangles, mass: 2 });
        const mesh = body.attached.find((r) => r instanceof MeshCollider) as
            | MeshCollider
            | undefined;
        expect(mesh?.contact).toBe('triangles');
        expect(shapeMass({ shape: 'mesh', triangles }).com[1]).toBeCloseTo(0.2, 10);
        expect(
            () => new RigidBody({ shape: 'mesh', triangles: triangles.slice(0, 9), mass: 1 }),
        ).toThrow(/malha/);
    });
});

describe('RigidBody — as regras de combinação do material (spec 045, R4)', () => {
    it('sem material, as padrão; com material, as dele; o código + 1 de cada uma no registro', () => {
        // geometric (1) + 1 = 2; max (3) + 1 = 4 → 2 + 8 × 4.
        expect(combineRules(undefined)).toBe(2 + 8 * 4);
        const ice = new MechanicalMaterial({
            frictionCombine: 'min',
            restitutionCombine: 'multiply',
        });
        expect(combineRules(ice)).toBe(3 + 8 * 5);
        const body = new RigidBody({ shape: 'sphere', radius: 0.1, material: ice });
        expect((body.data as { _rb_pad: number[] })._rb_pad[3]).toBe(3 + 8 * 5);
    });
});
