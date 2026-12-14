import { describe, expect, it } from 'vitest';
import { FluidBody, DEFAULT_FLUID_SOLVER } from '../bodies/FluidBody';
import { SoftBody } from '../bodies/SoftBody';
import { Cloth } from '../bodies/Cloth';
import { Rod } from '../bodies/Rod';
import { GranularBody } from '../bodies/GranularBody';
import { ArticulatedBody, articulatedBodiesByEvent } from '../bodies/ArticulatedBody';
import { RigidBody } from '../bodies/RigidBody';
import { JointConstraint } from '../constraints/JointConstraint';
import { workHarness } from '../../gpu/__tests__/helpers/workHarness';
import { fillPositions } from '../bodies/fill';
import { ParticlePhysics } from '../ParticlePhysics';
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

    describe('a haste e a corda (T060)', () => {
        const line = (n: number, length: number): number[] =>
            Array.from({ length: n }, (_, i) => [(i * length) / (n - 1), 2, 0]).flat();
        const massOf = (r: Rod): number[] => {
            const pos = r.data.body.pos!;
            return Array.from({ length: r.count }, (_, i) => {
                const w = pos[4 * i + 3]!;
                return w > 0 ? 1 / w : 0;
            });
        };

        it('a massa é a densidade vezes a seção vezes o comprimento; as pontas levam meio segmento', () => {
            const steel = new MechanicalMaterial({ density: 7850, youngModulus: 2e11 });
            const rod = new Rod({ position: line(11, 1), radius: 0.01, material: steel });
            const linear = 7850 * Math.PI * 0.01 ** 2;
            expect(rod.length).toBeCloseTo(1, 10);
            expect(rod.linearDensity).toBeCloseTo(linear, 10);
            const mass = massOf(rod);
            expect(mass.reduce((a, b) => a + b, 0) / linear).toBeCloseTo(1, 5);
            expect(mass[0]! / mass[5]!).toBeCloseTo(0.5, 5);
            expect(rod.segmentCount).toBe(10);
            expect(rod.algorithm).toBe('XPBD');
        });

        it('as complacências da haste de Cosserat são as do material (T072); os pontos presos ficam fixos', () => {
            const steel = new MechanicalMaterial({
                density: 7850,
                youngModulus: 2e11,
                poissonRatio: 0.3,
            });
            const rod = new Rod({
                position: line(5, 2),
                radius: 0.01,
                material: steel,
                pinned: [0],
            });
            const r = 0.01;
            const l = 0.5;
            const A = Math.PI * r * r;
            const I = (Math.PI * r ** 4) / 4;
            const G = 2e11 / (2 * 1.3);
            const seg = rod.data.segments!;
            const stretch = seg.stretch as Float32Array;
            const bend = seg.bend as Float32Array;
            // O estiramento l/(E A) e o cisalhamento l/(G A); a flexão l̄/(4 E I) e a torção l̄/(4 G J), J = 2I.
            expect(stretch[2]! / (l / (2e11 * A))).toBeCloseTo(1, 5);
            expect(stretch[0]! / (l / (G * A))).toBeCloseTo(1, 5);
            expect(bend[0]! / (l / (4 * 2e11 * I))).toBeCloseTo(1, 5);
            expect(bend[2]! / (l / (4 * G * 2 * I))).toBeCloseTo(1, 5);
            // A última junta não existe.
            expect(Array.from(seg.has_next as Uint32Array)).toEqual([1, 1, 1, 0]);
            // A inércia de um cilindro: m (3r² + l²)/12 para dobrar, m r²/2 para torcer.
            const m = 7850 * A * l;
            const inertia = seg.inertia as Float32Array;
            expect((inertia[0]! * (m * (3 * r * r + l * l))) / 12).toBeCloseTo(1, 5);
            expect((inertia[2]! * (m * r * r)) / 2).toBeCloseTo(1, 5);
            expect(massOf(rod)[0]).toBe(0);
        });

        it('os referenciais: o terceiro eixo ao longo de cada segmento, sem torção; dois pontos presos engastam', () => {
            const bent = [0, 0, 0, 0.1, 0, 0, 0.2, 0.05, 0, 0.25, 0.15, 0.05];
            const rod = new Rod({
                position: bent,
                pinned: [0, 1],
                material: new MechanicalMaterial({ youngModulus: 1e9 }),
            });
            const seg = rod.data.segments!;
            const q = seg.q as Float32Array;
            for (let k = 0; k < 3; k++) {
                const [x, y, z, w] = [q[4 * k]!, q[4 * k + 1]!, q[4 * k + 2]!, q[4 * k + 3]!];
                // A coluna z da rotação de q.
                const d3 = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
                const t = [0, 1, 2].map((c) => bent[3 * k + 3 + c]! - bent[3 * k + c]!);
                const n = Math.hypot(...t);
                for (let c = 0; c < 3; c++) expect(d3[c]!).toBeCloseTo(t[c]! / n, 5);
            }
            // O segmento entre os dois presos tem a orientação fixa; os outros, livres.
            const inertia = seg.inertia as Float32Array;
            expect([inertia[0], inertia[4], inertia[8]].map((v) => v! > 0)).toEqual([
                false,
                true,
                true,
            ]);
        });

        it('sem material: náilon, inextensível; erros claros', () => {
            const rope = new Rod({ position: line(3, 1) });
            expect(rope.linearDensity).toBeCloseTo(1150 * Math.PI * 0.005 ** 2, 12);
            // Inextensível e sem flexão nem torção (a corda ideal).
            expect(
                Array.from(rope.data.segments!.stretch as Float32Array).every((c) => c === 0),
            ).toBe(true);
            expect(Array.from(rope.data.segments!.has_next as Uint32Array)).toEqual([0, 0]);
            expect(() => new Rod({ position: [0, 0, 0] })).toThrow(/ao menos dois pontos/);
            expect(() => new Rod({ position: [0, 0, 0, 0, 0, 0] })).toThrow(/comprimento zero/);
        });
    });

    describe('o granular (T061)', () => {
        it('vai ao MPM sólido, com a areia e a neve pelo material (fase G)', () => {
            const sand = new GranularBody({ position: TETRA });
            expect(sand.algorithm).toBe('MPM');
            expect(sand.particleSchema).toBe(MPMSoftSchema);
            const dry = new MechanicalMaterial(MechanicalMaterial.SAND);
            expect(() => new GranularBody({ position: TETRA, material: dry })).not.toThrow();
            const snow = new MechanicalMaterial(MechanicalMaterial.SNOW);
            expect(() => new GranularBody({ position: TETRA, material: snow })).not.toThrow();
            expect(() => new GranularBody({ position: TETRA, motion: 'kinematic' })).toThrow(
                /não é cinemático/,
            );
        });
    });

    describe('o corpo articulado (T062)', () => {
        const arm = (): ArticulatedBody =>
            new ArticulatedBody({
                links: [
                    new RigidBody({ shape: 'box', halfExtents: [0.1, 0.1, 0.1], motion: 'static' }),
                    new RigidBody({
                        shape: 'capsule',
                        radius: 0.05,
                        halfHeight: 0.2,
                        position: [0, 0.3, 0],
                    }),
                    new RigidBody({
                        shape: 'capsule',
                        radius: 0.05,
                        halfHeight: 0.2,
                        position: [0, 0.8, 0],
                    }),
                ],
                joints: [
                    { a: 0, b: 1, kind: 'hinge', anchor: [0, 0.1, 0], axis: [0, 0, 1] },
                    { a: 1, b: 2, kind: 'ball', anchor: [0, 0.55, 0] },
                ],
            });

        it('entra na cena com os elos e as juntas, e sai com eles', () => {
            const h = workHarness();
            const stop = articulatedBodiesByEvent(h.world, h.events);
            const body = arm();
            h.world.insert(body);
            for (const m of [...body.links, ...body.joints])
                expect(h.world.entityIdOfResource(m)).toBeDefined();
            expect(body.joints.every((j) => j instanceof JointConstraint)).toBe(true);
            h.world.remove(body);
            for (const m of [...body.links, ...body.joints])
                expect(h.world.entityIdOfResource(m)).toBeUndefined();
            stop();
        });

        it('erros claros: junta para elo que não existe, elo ligado a ele mesmo, elo repetido', () => {
            const link = new RigidBody({ shape: 'sphere', radius: 0.1 });
            expect(() => new ArticulatedBody({ links: [link], joints: [{ a: 0, b: 1 }] })).toThrow(
                /aponta o elo b 1/,
            );
            expect(() => new ArticulatedBody({ links: [link], joints: [{ a: 0, b: 0 }] })).toThrow(
                /a ele mesmo/,
            );
            expect(() => new ArticulatedBody({ links: [link, link], joints: [] })).toThrow(
                /duas vezes/,
            );
        });
    });

    describe('o volume a preencher (T063)', () => {
        it('a caixa: uma grade no espaçamento do domínio, centrada no volume', () => {
            const physics = new ParticlePhysics({ particleSpacing: 0.1 });
            const p = fillPositions({
                shape: { box: { center: [0, 1, 0], halfExtents: [0.2, 0.1, 0.3] } },
                physics,
            });
            // 4 × 2 × 6 partículas de 10 cm nas larguras de 40, 20 e 60 cm.
            expect(p.length / 3).toBe(4 * 2 * 6);
            const ys = new Set(
                Array.from({ length: p.length / 3 }, (_, i) => p[3 * i + 1]!.toFixed(6)),
            );
            expect([...ys].sort()).toEqual(['0.950000', '1.050000']);
        });

        it('a esfera: só as partículas de centro dentro dela', () => {
            const p = fillPositions({
                shape: { sphere: { center: [0, 0, 0], radius: 0.5 } },
                physics: new ParticlePhysics({ particleSpacing: 0.1 }),
            });
            for (let i = 0; i < p.length; i += 3)
                expect(Math.hypot(p[i]!, p[i + 1]!, p[i + 2]!)).toBeLessThanOrEqual(0.5 + 1e-9);
            // Perto do volume da esfera em partículas (4/3 π r³ / s³ ≈ 524).
            expect(p.length / 3).toBeGreaterThan(400);
            expect(p.length / 3).toBeLessThan(560);
        });

        it('no líquido e no granular, no lugar das posições; um dos dois, nunca os dois', () => {
            const shape = { box: { center: [0, 0, 0], halfExtents: [0.1, 0.1, 0.1] } } as const;
            const water = new FluidBody({ fill: { shape } });
            expect(water.count).toBe(4 * 4 * 4);
            expect(new GranularBody({ fill: { shape } }).count).toBe(64);
            expect(() => new FluidBody({ position: [0, 0, 0], fill: { shape } })).toThrow(
                /não os dois/,
            );
            expect(() => new FluidBody({})).toThrow(/dê position .* ou fill/);
            expect(() =>
                fillPositions({
                    shape: { box: { center: [0, 0, 0], halfExtents: [0.01, 0.01, 0.01] } },
                }),
            ).toThrow(/nenhuma partícula cabe/);
        });
    });
});
