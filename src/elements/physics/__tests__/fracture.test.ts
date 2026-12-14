/**
 * A ruptura e o corpo articulado (spec 045, fase H): o limite de deformação das ligações pelo material, os registros
 * reservados para os pedaços, o pedaço de cada partícula na leitura, a junta que quebra e a energia do conjunto.
 */
import { describe, expect, it } from 'vitest';
import { SoftBody } from '../bodies/SoftBody';
import { Rod } from '../bodies/Rod';
import { RigidBody } from '../bodies/RigidBody';
import { ArticulatedBody } from '../bodies/ArticulatedBody';
import { JointConstraint } from '../constraints/JointConstraint';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import { MechanicalMaterial, breakStrainOf } from '../material/MechanicalMaterial';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
import { BodyRecordSchema, BodySleepSchema } from '../bodies/schemas/BodyRecordSchema';

const TETRA = [0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 0.1];
const BRITTLE = { density: 1000, youngModulus: 1e5, fractureStress: 1.5e3 } as const;

describe('a ruptura (spec 045, fase H)', () => {
    it('o limite de deformação é a tensão de ruptura sobre o módulo de Young; sem ruptura, zero', () => {
        expect(breakStrainOf(new MechanicalMaterial(BRITTLE))).toBeCloseTo(0.015, 9);
        expect(breakStrainOf(new MechanicalMaterial())).toBe(0);
        expect(breakStrainOf(undefined)).toBe(0);
    });

    it('as ligações do corpo levam o limite e, a dobradiça e o volume, os comprimentos de repouso dos pares', () => {
        const material = new MechanicalMaterial(BRITTLE);
        const xpbd = new SoftBody({
            solver: 'XPBD',
            position: TETRA,
            tetrahedra: [0, 1, 2, 3],
            material,
        });
        const edges = (xpbd.data as unknown as { edges: Record<string, ArrayLike<number>> }).edges;
        expect(Array.from(edges.break_strain!)).toEqual(new Array(6).fill(Math.fround(0.015)));
        const volumes = (xpbd.data as unknown as { volumes: Record<string, ArrayLike<number>> })
            .volumes;
        expect(volumes.rest_ab![0]).toBeCloseTo(0.1, 6);
        expect(volumes.rest_bc![0]).toBeCloseTo(Math.SQRT2 * 0.1, 6);
        const fem = new SoftBody({ position: TETRA, tetrahedra: [0, 1, 2, 3], material });
        const elements = (fem.data as unknown as { elements: Record<string, ArrayLike<number>> })
            .elements;
        expect(elements.break_strain![0]).toBeCloseTo(0.015, 6);
        const rod = new Rod({ position: [0, 1, 0, 0.1, 1, 0, 0.2, 1, 0], radius: 0.01, material });
        const segments = (rod.data as unknown as { segments: Record<string, ArrayLike<number>> })
            .segments;
        expect(segments.break_strain![1]).toBeCloseTo(0.015, 6);
    });

    it('o corpo que pode partir reserva os registros e o sono dos pedaços (padrão 8; `maxPieces`)', () => {
        const material = new MechanicalMaterial(BRITTLE);
        const body = new SoftBody({ position: TETRA, tetrahedra: [0, 1, 2, 3], material });
        expect(body.pieceCount).toBe(SoftBody.DEFAULT_MAX_PIECES);
        const descriptors = body.getDescriptors();
        expect(descriptors.find((d) => d.schema === BodyRecordSchema)?.count).toBe(8);
        expect(descriptors.find((d) => d.schema === BodySleepSchema)?.count).toBe(8);
        const record = (body.data as unknown as { record: { count: number[] } }).record;
        expect(record.count).toEqual(new Array(8).fill(4));
        const capped = new SoftBody({
            position: TETRA,
            tetrahedra: [0, 1, 2, 3],
            material,
            maxPieces: 3,
        });
        expect(capped.pieceCount).toBe(3);
        // Sem ruptura no material, ou no MPM, um registro só.
        expect(new SoftBody({ position: TETRA, tetrahedra: [0, 1, 2, 3] }).pieceCount).toBe(1);
        expect(
            () =>
                new SoftBody({ position: TETRA, tetrahedra: [0, 1, 2, 3], material, maxPieces: 0 }),
        ).toThrow(/maxPieces/);
    });

    it('a leitura dá o registro de cada partícula; `piecesOf` o pedaço (o da primeira é o 0)', () => {
        const record = XPBDSoftSchema.stride;
        expect(record).toBeGreaterThan(0);
        expect(SoftBody.piecesOf({ record: Int32Array.from([40, 40, 42, 41]) })).toEqual([
            0, 0, 2, 1,
        ]);
        expect(SoftBody.piecesOf(undefined)).toEqual([]);
        // O quarto inteiro do bloco das posições sai como `record` na leitura (o resto do bloco some na posição).
        const bytes = new ArrayBuffer(XPBDSoftSchema.stride * 2);
        const ints = new Int32Array(bytes);
        const at = XPBDSoftSchema.offsetOf('block') / 4;
        ints[at + 3] = 7;
        ints[XPBDSoftSchema.stride / 4 + at + 3] = 9;
        const one = XPBDSoftSchema.unpack(bytes);
        expect(one.record).toBe(7);
        expect(one.block).toBeUndefined();
    });

    it('a junta que quebra: os limites gravados; o limite não positivo é erro; a avulsa com o dela', () => {
        const a = new RigidBody({ shape: 'sphere', radius: 0.1, mass: 0 });
        const b = new RigidBody({ shape: 'sphere', radius: 0.1, position: [0, -0.3, 0] });
        const j = new JointConstraint({ a, b, breakForce: 200, breakTorque: 5 });
        expect(j.data.breaking).toEqual([200, 5, 0, 0]);
        expect(j.data.broken).toBe(0);
        expect(new JointConstraint({ a, b }).data.breaking).toEqual([0, 0, 0, 0]);
        expect(() => new JointConstraint({ a, b, breakForce: 0 })).toThrow(/breakForce/);
        const body = new SoftBody({
            solver: 'XPBD',
            position: TETRA,
            mass: 0.1,
            edges: { a: [0], b: [1] },
        });
        const d = new DistanceConstraint({
            a: { body, index: 0 },
            b: { body, index: 1 },
            breakStrain: 0.1,
        });
        expect(d.data.break_strain).toBe(0.1);
    });

    it('a energia do conjunto articulado é a soma das séries dos elos', () => {
        expect(
            ArticulatedBody.energyOf([
                { kinetic: 1, potential: 2, power: 0.5, window: 0.1 },
                undefined,
                { kinetic: 3, potential: -1, power: 0, window: 0.2 },
            ]),
        ).toEqual({
            kinetic: 4,
            potential: 1,
            power: 0.5,
            window: expect.closeTo(0.3, 12) as number,
        });
    });
});
