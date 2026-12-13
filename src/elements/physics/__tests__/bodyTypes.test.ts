import { describe, expect, it } from 'vitest';
import { FluidBody, DEFAULT_FLUID_SOLVER } from '../bodies/FluidBody';
import { SoftBody } from '../bodies/SoftBody';
import { Cloth } from '../bodies/Cloth';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import {
    FEMSchema,
    MPMFluidSchema,
    MPMSoftSchema,
    PBFSchema,
    SPHSchema,
    XPBDSoftSchema,
} from '../bodies/schemas';

/** Um tetraedro de lado 10 cm. */
const TETRA = [0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 0.1];

describe('os tipos de corpo pelo vocabulário do tipo (spec 045, fase E)', () => {
    describe('o solver como opção (T057)', () => {
        it('o volume com tetraedros vai ao FEM; com arestas, ao XPBD; só com pontos, ao MPM', () => {
            const fem = new SoftBody({ position: TETRA, tetrahedra: [0, 1, 2, 3] });
            const xpbd = new SoftBody({ position: TETRA, mass: 0.1, edges: { a: [0], b: [1] } });
            const mpm = new SoftBody({ position: TETRA });
            expect([fem.algorithm, xpbd.algorithm, mpm.algorithm]).toEqual(['FEM', 'XPBD', 'MPM']);
            expect(fem.particleSchema).toBe(FEMSchema);
            expect(xpbd.particleSchema).toBe(XPBDSoftSchema);
            expect(mpm.particleSchema).toBe(MPMSoftSchema);
        });

        it('o solver declarado vale; `algorithm` é sinônimo aceito; os dois diferentes são erro', () => {
            expect(new SoftBody({ solver: 'XPBD', position: TETRA, mass: 0.1 }).algorithm).toBe(
                'XPBD',
            );
            expect(new SoftBody({ algorithm: 'FEM', position: TETRA }).algorithm).toBe('FEM');
            expect(
                new SoftBody({ solver: 'MPM', algorithm: 'MPM', position: TETRA }).algorithm,
            ).toBe('MPM');
            expect(
                () => new SoftBody({ solver: 'XPBD', algorithm: 'FEM', position: TETRA }),
            ).toThrow(/solver 'XPBD' e algorithm 'FEM' diferentes/);
            expect(
                () => new FluidBody({ solver: 'SPH', algorithm: 'PBF', position: [0, 0, 0] }),
            ).toThrow(/solver 'SPH' e algorithm 'PBF' diferentes/);
        });

        it('o líquido vai ao PBF por padrão; SPH e MPM pela opção', () => {
            expect(DEFAULT_FLUID_SOLVER).toBe('PBF');
            const schemaOf = (b: FluidBody): unknown => b.particleSchema;
            expect(schemaOf(new FluidBody({ position: [0, 0, 0] }))).toBe(PBFSchema);
            expect(schemaOf(new FluidBody({ solver: 'SPH', position: [0, 0, 0] }))).toBe(SPHSchema);
            expect(schemaOf(new FluidBody({ algorithm: 'MPM', position: [0, 0, 0] }))).toBe(
                MPMFluidSchema,
            );
        });

        it('a validação do solver escolhido continua: arestas fora do XPBD são erro', () => {
            expect(
                () => new SoftBody({ solver: 'FEM', position: TETRA, edges: { a: [0], b: [1] } }),
            ).toThrow(/edges .* são do XPBD/);
        });
    });

    describe('o tecido (T059)', () => {
        /** Uma malha de n × n vértices de lado `size` (m) no plano y = 1, em dois triângulos por quadrado. */
        const sheet = (n: number, size: number): { position: number[]; triangles: number[] } => {
            const position: number[] = [];
            const triangles: number[] = [];
            for (let z = 0; z < n; z++)
                for (let x = 0; x < n; x++)
                    position.push((x * size) / (n - 1), 1, (z * size) / (n - 1));
            for (let z = 0; z + 1 < n; z++)
                for (let x = 0; x + 1 < n; x++) {
                    const i = x + n * z;
                    triangles.push(i, i + n, i + 1, i + 1, i + n, i + n + 1);
                }
            return { position, triangles };
        };
        const massOf = (c: Cloth): number[] => {
            const pos = c.data.body.pos!;
            return Array.from({ length: c.count }, (_, i) => {
                const w = pos[4 * i + 3]!;
                return w > 0 ? 1 / w : 0;
            });
        };

        it('a massa é a área vezes a densidade por área, repartida pelos vértices dos triângulos', () => {
            const cotton = new MechanicalMaterial({ density: 1500, youngModulus: 1e7 });
            const cloth = new Cloth({ ...sheet(5, 2), material: cotton, thickness: 0.0005 });
            expect(cloth.area).toBeCloseTo(4, 10);
            expect(cloth.arealDensity).toBeCloseTo(0.75, 10);
            const total = massOf(cloth).reduce((a, b) => a + b, 0);
            expect(total).toBeCloseTo(3, 6);
            expect(cloth.algorithm).toBe('XPBD');
            // As arestas dos triângulos sem repetir: 2·n·(n−1) da grade mais a diagonal de cada quadrado.
            expect(cloth.edgeCount).toBe(2 * 5 * 4 + 16);
            expect(cloth.faceCount).toBe(32);
        });

        it('os vértices presos ficam fixos; a complacência é a da membrana do material', () => {
            const cotton = new MechanicalMaterial({ density: 1500, youngModulus: 1e7 });
            const cloth = new Cloth({
                ...sheet(3, 1),
                material: cotton,
                thickness: 0.001,
                pinned: [0, 2],
            });
            const mass = massOf(cloth);
            expect([mass[0], mass[2]]).toEqual([0, 0]);
            expect(mass[1]!).toBeGreaterThan(0);
            const compliance = cloth.data.edges!.compliance!;
            for (const c of Array.from(compliance)) expect(c * 1e7 * 0.001).toBeCloseTo(1, 6);
        });

        it('sem material: 0,2 kg/m² e inextensível; erros de malha claros', () => {
            const cloth = new Cloth(sheet(2, 1));
            expect(cloth.arealDensity).toBe(0.2);
            expect(Array.from(cloth.data.edges!.compliance!).every((c) => c === 0)).toBe(true);
            expect(
                () => new Cloth({ position: [0, 0, 0, 1, 0, 0, 2, 0, 0], triangles: [0, 1, 2] }),
            ).toThrow(/área zero/);
            expect(() => new Cloth({ position: [0, 0, 0], triangles: [0, 1] })).toThrow(
                /3 por triângulo/,
            );
        });
    });
});
