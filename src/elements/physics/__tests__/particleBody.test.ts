/**
 * Corpos de partículas (spec 008, US2): um Resource com N partículas por campo, schema pelo algoritmo, padrões por
 * partícula iguais aos de antes (uma entidade por partícula), validação dos arrays e arestas internas do XPBD.
 */
import { describe, it, expect } from 'vitest';
import { KinematicControl, KinematicLocalSchema } from '../bodies/KinematicControl';
import { SoftBody } from '../bodies/SoftBody';
import { FluidBody } from '../bodies/FluidBody';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
import { PBFSchema } from '../bodies/schemas/PBFSchema';
import { MPMSoftSchema } from '../bodies/schemas/MPMSoftSchema';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { NONE } from '../../../scene/shaders/engineConstants';
import { BODY_FLAG, BodyRecordSchema } from '../bodies/schemas/BodyRecordSchema';
import { RigidBody } from '../bodies/RigidBody';
import { motionFlags, type BodyMotion } from '../bodies/PhysicsBody';
import { MechanicalMaterial, lameOf } from '../material/MechanicalMaterial';
import { workHarness } from '../../gpu/__tests__/helpers/workHarness';

const list = (v: ArrayLike<number> | undefined): number[] => Array.from(v ?? []);

describe('SoftBody — contêiner de partículas', () => {
    it('XPBD: N do tamanho de position, inv_mass por partícula em pos.w, pred = pos, o raio no campo radius', () => {
        const b = new SoftBody({ algorithm: 'XPBD', position: [1, 2, 3, 4, 5, 6], mass: [2, 0] });
        expect(b.count).toBe(2);
        const desc = b.getDescriptors()[0]!;
        expect(desc.schema).toBe(XPBDSoftSchema);
        expect(desc.count).toBe(2);
        expect(desc.upload).toBe('initial');
        expect(list(b.data.body.pos)).toEqual([1, 2, 3, 0.5, 4, 5, 6, 0]);
        expect(list(b.data.body.pred)).toEqual([1, 2, 3, 0, 4, 5, 6, 0]);
        // O raio de contato contra as partículas de outros solvers (P7), num campo próprio.
        expect(list(b.data.body.radius)).toEqual([
            Math.fround(SoftBody.CONTACT_RADIUS),
            Math.fround(SoftBody.CONTACT_RADIUS),
        ]);
    });

    it('com triângulos (a casca dos tetraedros), o nó tem só a película: a superfície é dos triângulos (C11)', () => {
        const b = new SoftBody({
            algorithm: 'FEM',
            position: [0, 0, 0, 0.2, 0, 0, 0, 0.2, 0, 0, 0, 0.2],
            mass: 1,
            tetrahedra: [0, 1, 2, 3],
        });
        expect(b.faceCount).toBe(4);
        for (const r of list(b.data.body.radius))
            expect(r).toBe(Math.fround(SoftBody.SURFACE_SKIN));
    });

    it('massa única para todas; ausente ⇒ fixas', () => {
        const b = new SoftBody({ algorithm: 'FEM', position: [0, 1, 0, 0, 2, 0], mass: 4 });
        expect(list(b.data.body.pos)).toEqual([0, 1, 0, 0.25, 0, 2, 0, 0.25]);
        expect(list(new SoftBody({ algorithm: 'FEM', position: [0, 0, 0] }).data.body.pos)[3]).toBe(
            0,
        );
    });

    it('MPM: F = I por partícula, massa do material (pos.w = 0)', () => {
        const b = new SoftBody({ algorithm: 'MPM', position: [1, 2, 3, 4, 5, 6], mass: 5 });
        expect(b.getDescriptors()[0]!.schema).toBe(MPMSoftSchema);
        expect(list(b.data.body.pos)).toEqual([1, 2, 3, 0, 4, 5, 6, 0]);
        expect(list(b.data.body.F_col1)).toEqual([0, 1, 0, 0, 0, 1, 0, 0]);
    });

    it('arrays inconsistentes, N = 0 e massa negativa: erros com o campo e os tamanhos', () => {
        expect(() => new SoftBody({ algorithm: 'XPBD', position: [] })).toThrow(
            /position tem 0 valores/,
        );
        expect(() => new SoftBody({ algorithm: 'XPBD', position: [0, 0] })).toThrow(
            /3 \(x, y, z\)/,
        );
        expect(
            () => new SoftBody({ algorithm: 'XPBD', position: [0, 0, 0, 1, 1, 1], mass: [1] }),
        ).toThrow(/mass tem 1 valores; com 2 partículas são 2/);
        expect(() => new SoftBody({ algorithm: 'XPBD', position: [0, 0, 0], mass: -1 })).toThrow(
            /massa/,
        );
    });

    it('edges: arestas internas no pool de restrições, com slotRefs na faixa do corpo', () => {
        const b = new SoftBody({
            algorithm: 'XPBD',
            position: [0, 0, 0, 3, 4, 0, 6, 8, 0],
            mass: 1,
            edges: { a: [0, 1], b: [1, 2], compliance: 1e-6 },
        });
        const edges = b.getDescriptors().find((d) => d.id === 'edges')!;
        expect(edges.schema).toBe(DistanceConstraint.schema);
        expect(edges.count).toBe(2);
        expect(edges.slotRefs).toEqual({ i: 'self:body', j: 'self:body' });
        expect(list(b.data.edges?.rest_length)).toEqual([5, 5]);
        expect(list(b.data.edges?.compliance).map((c) => Math.fround(1e-6) === c)).toEqual([
            true,
            true,
        ]);
    });

    it('edges: índice fora do corpo e algoritmo sem restrições são erro', () => {
        expect(
            () =>
                new SoftBody({
                    algorithm: 'XPBD',
                    position: [0, 0, 0, 1, 0, 0],
                    edges: { a: [0], b: [2] },
                }),
        ).toThrow(/edges.b\[0\] = 2 fora das 2 partículas/);
        expect(
            () =>
                new SoftBody({
                    algorithm: 'FEM',
                    position: [0, 0, 0, 1, 0, 0],
                    edges: { a: [0], b: [1] },
                }),
        ).toThrow(/edges.*XPBD/);
    });
});

describe('FluidBody — contêiner de partículas', () => {
    it('a posição longe da origem fica em 64 bits até o empacotamento (spec 044), com reserva ou sem', () => {
        // A 10⁶ m, em f32 a posição perderia ~6 cm antes de virar bloco e parte local.
        const x = 977 * 1024 + 0.123456;
        for (const capacity of [undefined, 3]) {
            const b = new FluidBody({
                algorithm: 'PBF',
                position: [x, 0.5, -x],
                ...(capacity === undefined ? {} : { capacity }),
            });
            expect(b.data.body.pos![0]).toBe(x);
            expect(b.data.body.pos![2]).toBe(-x);
        }
    });

    it('SPH/PBF/MPM selecionam o schema; pos.w/vel.w em 0', () => {
        for (const [algorithm, name] of [
            ['SPH', 'SPHSchema'],
            ['PBF', 'PBFSchema'],
            ['MPM', 'MPMFluidSchema'],
        ] as const) {
            expect(
                new FluidBody({ algorithm, position: [0, 0, 0] }).getDescriptors()[0]!.schema!.name,
            ).toBe(name);
        }
        const b = new FluidBody({ algorithm: 'SPH', position: [1, 2, 3], velocity: [4, 5, 6] });
        expect(list(b.data.body.pos)).toEqual([1, 2, 3, 0]);
        expect(list(b.data.body.vel)).toEqual([4, 5, 6, 0]);
        expect(b.data.body.F_col0).toBeUndefined();
        expect(
            list(new FluidBody({ algorithm: 'MPM', position: [0, 1, 0] }).data.body.F_col2),
        ).toEqual([0, 0, 1, 0]);
    });

    it('domínio e cru empacotam os mesmos bytes', () => {
        const domain = new FluidBody({ algorithm: 'PBF', position: [1, 2, 3, 4, 5, 6] });
        const raw = new FluidBody({
            schema: PBFSchema,
            count: 2,
            data: { pos: [1, 2, 3, 0, 4, 5, 6, 0] },
        });
        expect(PBFSchema.packRange(domain.data.body, 0, 2)).toEqual(
            PBFSchema.packRange(raw.data.body, 0, 2),
        );
    });

    it('velocity com tamanho errado e schema sem pos: vec4f são erro', () => {
        expect(
            () => new FluidBody({ algorithm: 'SPH', position: [0, 0, 0], velocity: [1] }),
        ).toThrow(/velocity/);
        const bare = new StructSchema('NoPos', { x: FieldType.vec4f });
        expect(() => new FluidBody({ schema: bare, count: 1 })).toThrow(/pos: vec4f/);
    });
});

describe('DistanceConstraint — entre corpos', () => {
    it('{ body, index } com slotRefs ref:body; pools diferentes é erro', () => {
        const a = new SoftBody({ algorithm: 'XPBD', position: [0, 0, 0] });
        const b = new SoftBody({ algorithm: 'XPBD', position: [1, 0, 0] });
        const c = new DistanceConstraint({
            a: { body: a, index: 0 },
            b: { body: b, index: 0 },
            restLength: 1,
        });
        expect(c.getDescriptors()[0]!.slotRefs).toEqual({ i: 'ref:body', j: 'ref:body' });
        const fluid = new FluidBody({ algorithm: 'SPH', position: [0, 0, 0] });
        expect(
            () =>
                new DistanceConstraint({ a: { body: a, index: 0 }, b: { body: fluid, index: 0 } }),
        ).toThrow(/pools diferentes/);
    });
});

describe('o registro do corpo e o índice dele em cada partícula (spec 045, R2)', () => {
    it('todo corpo de partículas declara o registro; a partícula o referencia em `block.w`', () => {
        for (const body of [
            new FluidBody({ algorithm: 'SPH', position: [0, 0, 0, 1, 0, 0] }),
            new FluidBody({ algorithm: 'PBF', position: [0, 0, 0, 1, 0, 0] }),
            new FluidBody({ algorithm: 'MPM', position: [0, 0, 0, 1, 0, 0] }),
            new SoftBody({ algorithm: 'XPBD', position: [0, 0, 0, 1, 0, 0], mass: 1 }),
            new SoftBody({ algorithm: 'FEM', position: [0, 0, 0, 1, 0, 0], mass: 1 }),
            new SoftBody({ algorithm: 'MPM', position: [0, 0, 0, 1, 0, 0] }),
        ]) {
            const [particles, record] = body.getDescriptors();
            expect(particles!.slotRefs).toEqual({ 'block.w': 'self:record' });
            expect(record).toMatchObject({
                id: 'record',
                schema: BodyRecordSchema,
                storage: 'pool',
                upload: 'initial',
                count: 1,
                slotRefs: { first: 'self:body', sleep_control: 'ref:request' },
            });
            expect(body.data.record).toEqual({
                first: [0],
                count: [2],
                material: [NONE.value],
                // O corpo mole e o fluido podem dormir (spec 045, T047; C29).
                flags: [BODY_FLAG.sleeps],
                // O limite de velocidade dos corpos moles (spec 045, T038); 0 (sem limite) nos outros.
                max_speed: [body instanceof SoftBody ? SoftBody.DEFAULT_MAX_SPEED : 0],
                // O pedido do autor ao sono (spec 045, T048): o recurso à parte, parte do corpo.
                sleep_control: [{ body: body.sleepControl, index: 0 }],
                // O alvo e as posições no corpo do cinemático (spec 045, T049): sem uso nos outros.
                kinematic: [0],
                kinematic_first: [0],
            });
        }
        expect(BodyRecordSchema.stride).toBe(32);
    });

    it('na GPU: `first` é a faixa do corpo no pool, `block.w` de cada partícula o slot do registro, o bloco fica', () => {
        const h = workHarness();
        const a = new FluidBody({ algorithm: 'PBF', position: [0, 0, 0, 1, 0, 0, 2, 0, 0] });
        // Longe da origem: o empacotamento divide a posição em bloco e parte local (spec 044).
        const b = new FluidBody({ algorithm: 'PBF', position: [5000, 1, 0, 5001, 1, 0] });
        h.world.insert(a);
        const idB = h.world.insert(b);
        h.frame();
        const u32 = (pool: string): Uint32Array => {
            const bytes = h.bytesOf(h.resources.poolBufferSpec(pool)!);
            return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        };
        const records = u32('BodyRecord');
        const slotB = h.resources.poolSlotOf('BodyRecord', idB)!;
        expect(slotB).toBe(1);
        // O corpo b: as partículas 3 e 4 do pool, sem material declarado; o fluido pode dormir (C29).
        expect([...records.slice(slotB * 8, slotB * 8 + 4)]).toEqual([
            3,
            2,
            NONE.value,
            BODY_FLAG.sleeps,
        ]);
        expect([...records.slice(0, 2)]).toEqual([0, 3]);
        const stride = PBFSchema.stride / 4;
        const block = PBFSchema.offsetOf('block') / 4;
        const particles = new Int32Array(u32(PBFSchema.name).buffer);
        const blocksOf = (i: number): number[] => [
            ...particles.slice(i * stride + block, i * stride + block + 4),
        ];
        expect(blocksOf(0)[3]).toBe(0);
        expect(blocksOf(2)[3]).toBe(0);
        expect(blocksOf(3)[3]).toBe(1);
        expect(blocksOf(4)[3]).toBe(1);
        // O bloco da posição continua o do empacotamento.
        expect(blocksOf(3).slice(0, 3)).not.toEqual([0, 0, 0]);
        expect(blocksOf(0).slice(0, 3)).toEqual([0, 0, 0]);
    });

    it('com material: o registro guarda o slot dele; o material tem de estar na cena antes do corpo', () => {
        const h = workHarness();
        const oil = new MechanicalMaterial(MechanicalMaterial.OIL);
        const body = new FluidBody({ algorithm: 'SPH', position: [0, 0, 0], material: oil });
        expect(body.material).toBe(oil);
        expect(body.getDescriptors()[1]!.slotRefs).toEqual({
            first: 'self:body',
            material: 'ref:material',
            sleep_control: 'ref:request',
        });
        expect(() => h.world.insert(body)).toThrow(/insira-o antes/);
        const h2 = workHarness();
        h2.world.insert(new MechanicalMaterial());
        const idOil = h2.world.insert(oil);
        const idBody = h2.world.insert(
            new FluidBody({ algorithm: 'SPH', position: [0, 0, 0], material: oil }),
        );
        h2.frame();
        const bytes = h2.bytesOf(h2.resources.poolBufferSpec('BodyRecord')!);
        const records = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        const slot = h2.resources.poolSlotOf('BodyRecord', idBody)!;
        expect(records[slot * 8 + 2]).toBe(h2.resources.poolSlotOf('MechanicalMaterial', idOil));
        expect(records[slot * 8 + 2]).toBe(1);
    });

    it('corpo cru com esquema sem `block`: tem o registro, sem a referência por partícula', () => {
        const other = new StructSchema('OtherParticle', { pos: FieldType.vec4f });
        const body = new FluidBody({ schema: other, count: 2 });
        const [particles, record] = body.getDescriptors();
        expect(particles!.slotRefs).toBeUndefined();
        expect(record!.id).toBe('record');
    });
});

describe('o corpo mole com material mecânico (spec 045, T013)', () => {
    // Um tetraedro de catetos 0,2 m: volume 0,2³/6.
    const position = [0, 0, 0, 0.2, 0, 0, 0, 0.2, 0, 0, 0, 0.2];
    const tetrahedra = [0, 1, 2, 3];
    const volume = 0.2 ** 3 / 6;

    it('FEM sem massa dada: a massa de cada nó pela densidade — um quarto da de cada tetraedro em volta', () => {
        const rubber = new MechanicalMaterial(MechanicalMaterial.RUBBER);
        const body = new SoftBody({ algorithm: 'FEM', position, tetrahedra, material: rubber });
        const invMass = [0, 1, 2, 3].map((i) => list(body.data.body.pos)[i * 4 + 3]!);
        for (const w of invMass) expect(1 / w).toBeCloseTo((1100 * volume) / 4, 10);
        // A massa dada à mão continua valendo.
        const given = new SoftBody({
            algorithm: 'FEM',
            position,
            tetrahedra,
            material: rubber,
            mass: 2,
        });
        expect(list(given.data.body.pos)[3]).toBe(0.5);
    });

    it('FEM: μ e λ dos elementos saem do material; o que `elastic` dá vale sobre ele', () => {
        const rubber = new MechanicalMaterial(MechanicalMaterial.RUBBER);
        const [mu, lambda] = lameOf(5e6, 0.48);
        const body = new SoftBody({ algorithm: 'FEM', position, tetrahedra, material: rubber });
        const elements = body.data.elements as Record<string, ArrayLike<number>>;
        const lame = (e: Record<string, ArrayLike<number>>): number[] => {
            // μ e λ ficam nos quartos componentes de duas colunas do elemento (o layout de `FEMElementSchema`).
            const all = Object.values(e).flatMap((v) => Array.from(v));
            return [all.find((v) => Math.abs(v / mu - 1) < 1e-5) ?? NaN];
        };
        expect(lame(elements)[0]! / mu).toBeCloseTo(1, 5);
        const all = Object.values(elements).flatMap((v) => Array.from(v));
        expect(all.some((v) => Math.abs(v / lambda - 1) < 1e-5)).toBe(true);
        const softer = new SoftBody({
            algorithm: 'FEM',
            position,
            tetrahedra,
            material: rubber,
            elastic: { youngModulus: 1e4 },
        });
        const [mu2] = lameOf(1e4, 0.48);
        const all2 = Object.values(
            softer.data.elements as Record<string, ArrayLike<number>>,
        ).flatMap((v) => Array.from(v));
        expect(all2.some((v) => Math.abs(v / mu2 - 1) < 1e-5)).toBe(true);
    });

    it('XPBD sem compliance dada: a de uma barra do material, 1 / (E × comprimento de repouso)', () => {
        // A madeira sem o Poisson: o XPBD não o lê (spec 045, T058).
        const wood = new MechanicalMaterial({ density: 500, youngModulus: 1e10, friction: 0.5 });
        const edges = { a: [0, 1], b: [1, 2] };
        const line = [0, 0, 0, 0.5, 0, 0, 0.5, 0.25, 0];
        const body = new SoftBody({
            algorithm: 'XPBD',
            position: line,
            mass: 1,
            edges,
            material: wood,
        });
        const compliance = list(body.data.edges?.compliance);
        // Gravada em f32.
        expect(compliance[0]).toBe(Math.fround(1 / (1e10 * 0.5)));
        expect(compliance[1]).toBe(Math.fround(1 / (1e10 * 0.25)));
        // Dada à mão, vale a dada; sem material, 0 como antes.
        expect(
            list(
                new SoftBody({
                    algorithm: 'XPBD',
                    position: line,
                    mass: 1,
                    edges: { ...edges, compliance: 1e-6 },
                    material: wood,
                }).data.edges?.compliance,
            ),
        ).toEqual([Math.fround(1e-6), Math.fround(1e-6)]);
        expect(
            list(
                new SoftBody({ algorithm: 'XPBD', position: line, mass: 1, edges }).data.edges
                    ?.compliance,
            ),
        ).toEqual([0, 0]);
    });
});

describe('SoftBody — o limite de velocidade declarado (spec 045, T038)', () => {
    it('padrão 30 m/s no registro; Infinity sem limite (0); ≤ 0 é erro', () => {
        const record = (o: { maxSpeed?: number }) =>
            new SoftBody({ algorithm: 'XPBD', position: [0, 0, 0], mass: 1, ...o }).data.record!
                .max_speed[0];
        expect(record({})).toBe(SoftBody.DEFAULT_MAX_SPEED);
        expect(record({ maxSpeed: 12 })).toBe(12);
        expect(record({ maxSpeed: Infinity })).toBe(0);
        expect(() => record({ maxSpeed: 0 })).toThrow(RangeError);
    });
});

describe('o tipo de movimento do corpo (spec 045, T043)', () => {
    it('as marcas no registro; o cinemático e o estático com massa zero; o desconhecido é erro', () => {
        expect(motionFlags(undefined)).toBe(0);
        expect(motionFlags('dynamic')).toBe(0);
        expect(motionFlags('kinematic')).toBe(BODY_FLAG.kinematic);
        expect(motionFlags('static')).toBe(BODY_FLAG.fixed);
        expect(() => motionFlags('flying' as BodyMotion)).toThrow(RangeError);
        const soft = new SoftBody({
            algorithm: 'XPBD',
            position: [0, 0, 0, 1, 0, 0],
            mass: 1,
            motion: 'static',
        });
        expect(soft.data.record!.flags[0]).toBe(BODY_FLAG.fixed | BODY_FLAG.sleeps);
        expect((soft.data.body as { pos: number[] }).pos[3]).toBe(0);
        const fluid = new FluidBody({ algorithm: 'PBF', position: [0, 0, 0], motion: 'static' });
        expect(fluid.data.record!.flags[0]).toBe(BODY_FLAG.fixed | BODY_FLAG.sleeps);
        // O fluido não é cinemático (o que se move à mão dentro dele é outro corpo; spec 045, T049).
        expect(
            () => new FluidBody({ algorithm: 'PBF', position: [0, 0, 0], motion: 'kinematic' }),
        ).toThrow(/não é cinemático/);
        const rigid = new RigidBody({ shape: 'sphere', radius: 0.1, mass: 2, motion: 'kinematic' });
        const d = rigid.data as { pos: number[]; com: number[] };
        expect(d.pos[3]).toBe(0);
        expect(d.com[3]).toBe(BODY_FLAG.kinematic);
        expect(
            (new RigidBody({ shape: 'sphere', radius: 0.1, mass: 2 }).data as { com: number[] })
                .com[3],
        ).toBe(0);
    });
});

describe('o pedido do autor ao sono (spec 045, T048)', () => {
    it('wake() e sleep() mudam o contador do recurso à parte, com o pedido no bit de baixo', () => {
        const body = new SoftBody({ algorithm: 'XPBD', position: [0, 0, 0], mass: 1 });
        expect(body.sleepControl.data.request).toBe(0);
        body.sleep();
        expect(body.sleepControl.data.request).toBe(0b11);
        body.wake();
        expect(body.sleepControl.data.request).toBe(0b100);
        body.wake();
        expect(body.sleepControl.data.request).toBe(0b110);
        // O recurso do pedido é da CPU, enviado quando muda; o corpo é da GPU depois da inserção.
        expect(body.sleepControl.getDescriptors()[0]!.upload).toBeUndefined();
    });
});

describe('o corpo cinemático (spec 045, T049)', () => {
    it('o corpo mole guarda as posições no corpo em volta do centro; o registro aponta o alvo e elas', () => {
        const body = new SoftBody({
            algorithm: 'XPBD',
            position: [0, 0, 0, 2, 0, 0, 1, 3, 0],
            motion: 'kinematic',
        });
        const locals = body.getDescriptors().find((d) => d.id === 'locals');
        expect(locals).toMatchObject({ schema: KinematicLocalSchema, upload: 'initial', count: 3 });
        expect(Array.from(body.data.locals!.local)).toEqual([
            -1, -1, 0, 0, 1, -1, 0, 0, 0, 2, 0, 0,
        ]);
        const record = body.getDescriptors().find((d) => d.id === 'record');
        expect(record?.slotRefs).toMatchObject({
            kinematic: 'ref:target',
            kinematic_first: 'self:locals',
        });
        expect(body.data.record!.kinematic[0]).toMatchObject({ index: 0 });
        // `moveTo` muda o alvo (o centro e a rotação em volta dele), um recurso à parte da CPU.
        body.moveTo([5, 1, 0], [0, 0, 1, 0]);
        const target = body.attached.find((c) => c instanceof KinematicControl) as
            | KinematicControl
            | undefined;
        expect(target?.data).toEqual({ position: [5, 1, 0, 0], rotation: [0, 0, 1, 0] });
        // Sem `motion: 'kinematic'`, nada disso; e `moveTo` é erro.
        const free = new SoftBody({ algorithm: 'XPBD', position: [0, 0, 0], mass: 1 });
        expect(free.getDescriptors().some((d) => d.id === 'locals')).toBe(false);
        expect(() => free.moveTo([0, 0, 0])).toThrow(/cinemático/);
        expect(
            () => new SoftBody({ algorithm: 'MPM', position: [0, 0, 0], motion: 'kinematic' }),
        ).toThrow(/XPBD e do FEM/);
    });

    it('o rígido: o alvo começa no centro de massa; moveTo recebe a origem da forma', () => {
        const rigid = new RigidBody({
            shape: 'sphere',
            radius: 0.1,
            mass: 1,
            motion: 'kinematic',
            position: [1, 2, 3],
        });
        expect(rigid.kinematic?.data.position).toEqual([1, 2, 3, 0]);
        rigid.moveTo([4, 5, 6]);
        expect(rigid.kinematic?.data.position).toEqual([4, 5, 6, 0]);
        expect(() =>
            new RigidBody({ shape: 'sphere', radius: 0.1, mass: 1 }).moveTo([0, 0, 0]),
        ).toThrow(/cinemático/);
    });
});
