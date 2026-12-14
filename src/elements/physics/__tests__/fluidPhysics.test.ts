import { describe, expect, it, vi } from 'vitest';
import { SPHFlow } from '../flows/SPHFlow';
import { PBFFlow } from '../flows/PBFFlow';
import { MPMFlow } from '../flows/MPMFlow';
import { FluidBody } from '../bodies/FluidBody';
import { SoftBody } from '../bodies/SoftBody';
import { SurfacePhysics } from '../wetting/SurfacePhysics';
import { ParticlePhysics, TAIT_GAMMA } from '../ParticlePhysics';
import type { WriteCall } from '../../../scene/__tests__/helpers/fakeResourceCore';
import { countPasses } from './helpers/recordingFrame';
import { solverScene } from './helpers/solverScene';
import { MPMSimParamsSchema, PBFSimParamsSchema, SPHSimParamsSchema } from '../schemas/simParams';
import { MechanicalMaterial, lameOf } from '../material/MechanicalMaterial';
import { FluidMaterialRowSchema, MPMMaterialRowSchema } from '../material/schemas';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';

/** Índice f32/u32 de um campo do schema. */
const at = (schema: StructSchema, field: string): number => schema.offsetOf(field) / 4;

/** Última escrita de um buffer cujo discriminador contém `part`, como f32/u32. */
function lastWrite(
    writes: WriteCall[],
    part: string | RegExp,
): { f32: Float32Array; u32: Uint32Array } {
    const w = [...writes].reverse().find((x) => {
        const d = (x.spec as { discriminator?: string }).discriminator;
        if (d === undefined) return false;
        return typeof part === 'string' ? d.includes(part) : part.test(d);
    });
    if (w === undefined) throw new Error(`sem escrita em ${String(part)}`);
    const buf = w.bytes.buffer.slice(w.bytes.byteOffset, w.bytes.byteOffset + w.bytes.byteLength);
    return { f32: new Float32Array(buf), u32: new Uint32Array(buf) };
}

const OPTIONS = {
    restDensity: 900,
    particleSpacing: 0.04,
    speedOfSound: 12,
    viscosity: 0.02,
    restitution: 0.3,
    domainMin: [-1, -0.5, -1],
    domainMax: [1, 1.5, 1],
} as const;
/** Referência para as expectativas; cada cena recebe a sua instância (reuso de instância é proibido). */
const material = new ParticlePhysics(OPTIONS);

describe('SPHFlow — parâmetros do ParticlePhysics', () => {
    async function sph(withMaterial = true) {
        const s = await solverScene();
        s.scene.flows.register((ctx) => new SPHFlow(ctx), {
            type: 'SPHFlow',
            phase: 'physics',
            bodyType: 'SPHSchema',
        });
        if (withMaterial) s.scene.world.insert(new ParticlePhysics(OPTIONS));
        s.scene.world.insert(new FluidBody({ algorithm: 'SPH', position: [0, 0, 0] }));
        return s;
    }

    it('massa, h, rigidez de Tait, viscosidade, restituição e domínio gravados nos parâmetros', async () => {
        const s = await sph();
        s.step(1 / 60);
        const { f32 } = lastWrite(s.writes, 'sph_params:');
        expect(f32[at(SPHSimParamsSchema, 'h')]).toBeCloseTo(material.sphSmoothingLength, 6);
        expect(f32[at(SPHSimParamsSchema, 'gamma')]).toBe(TAIT_GAMMA);
        expect(f32[at(SPHSimParamsSchema, 'bound_min')]).toBe(-1);
        expect(f32[at(SPHSimParamsSchema, 'bound_min') + 1]).toBe(-0.5);
        // O que é do material (spec 045) está na linha dele na tabela do solver: a 0 é a do material padrão da cena,
        // que recebe as propriedades de material do ParticlePhysics.
        const row = lastWrite(s.writes, 'sph_materials:rows').f32;
        expect(row[at(FluidMaterialRowSchema, 'rest_density')]).toBeCloseTo(900);
        expect(row[at(FluidMaterialRowSchema, 'stiffness')]).toBeCloseTo(
            (900 * 144) / TAIT_GAMMA,
            1,
        );
        expect(row[at(FluidMaterialRowSchema, 'viscosity')]).toBeCloseTo(0.02);
        expect(row[at(FluidMaterialRowSchema, 'restitution')]).toBeCloseTo(0.3);
        expect(row[at(FluidMaterialRowSchema, 'mass')]).toBeCloseTo(material.particleMass, 6);
        expect(row[at(FluidMaterialRowSchema, 'inv_mass')]).toBeCloseTo(
            1 / material.particleMass,
            2,
        );
    });

    it('dois corpos de materiais diferentes: cada um na linha do registro dele, com a massa pela densidade (spec 045)', async () => {
        const s = await sph();
        const oil = new MechanicalMaterial(MechanicalMaterial.OIL);
        s.scene.world.insert(oil);
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: [0.5, 0, 0], material: oil }),
        );
        s.step(1 / 60);
        const row = lastWrite(s.writes, 'sph_materials:rows').f32;
        const stride = FluidMaterialRowSchema.stride / 4;
        const volume = material.particleSpacing ** 3;
        expect(row[at(FluidMaterialRowSchema, 'rest_density')]).toBeCloseTo(900);
        expect(row[stride + at(FluidMaterialRowSchema, 'rest_density')]).toBeCloseTo(920);
        expect(row[stride + at(FluidMaterialRowSchema, 'mass')]).toBeCloseTo(920 * volume, 6);
        expect(row[stride + at(FluidMaterialRowSchema, 'viscosity')]).toBeCloseTo(0.06);
        expect(row[stride + at(FluidMaterialRowSchema, 'stiffness')]).toBeCloseTo(
            (920 * 144) / TAIT_GAMMA,
            1,
        );
        // O material de cada corpo: o padrão da cena (slot 0) e o óleo (slot 1) — é por ele que os programas sabem
        // que dois vizinhos são de materiais diferentes.
        const u32 = lastWrite(s.writes, 'sph_materials:rows').u32;
        expect(u32[at(FluidMaterialRowSchema, 'material')]).toBe(0);
        expect(u32[stride + at(FluidMaterialRowSchema, 'material')]).toBe(1);
    });

    it('substeps pelo passo estável (CFL 0,4 h/c)', async () => {
        const s = await sph();
        const passes = s.step(1 / 60);
        const expected = ParticlePhysics.substepsFor(1 / 60, material.sphStableDt);
        expect(expected).toBeGreaterThan(1);
        expect(countPasses(passes, 'SPHFlow.density')).toBe(expected);
    });

    it('vizinhança com raio = 2h e grade pelo domínio', async () => {
        const s = await sph();
        s.step(1 / 60);
        const { f32, u32 } = lastWrite(s.writes, /ns:sph:gen\d+:params/);
        const cell = 2 * material.sphSmoothingLength;
        expect(f32[0]).toBe(-1);
        expect(f32[3]).toBeCloseTo(cell, 6);
        expect(u32[4]).toBe(Math.ceil(2 / cell - 1e-9));
        expect(u32[5]).toBe(Math.ceil(2 / cell - 1e-9));
    });

    it('grade recriada pelo material: buffers da busca com geração nova (não repetem as specs da anterior)', async () => {
        const s = await sph();
        s.step(1 / 60);
        const created = vi
            .mocked(s.core.create)
            .mock.calls.map((c) => (c[0] as { discriminator?: string }).discriminator ?? '');
        // A busca do construtor (grade padrão) e a do material: discriminadores distintos.
        expect(created.some((d) => d.includes('sph:gen0'))).toBe(true);
        expect(created.some((d) => d.includes('sph:gen1'))).toBe(true);
    });

    it('XSPH, coesão, adesão e suporte 2h do material (spec 030)', async () => {
        const s = await solverScene();
        s.scene.flows.register((ctx) => new SPHFlow(ctx), {
            type: 'SPHFlow',
            phase: 'physics',
            bodyType: 'SPHSchema',
        });
        const m = new ParticlePhysics({ ...OPTIONS, xsph: 0.1, cohesion: 0.5, adhesion: 0.25 });
        s.scene.world.insert(m);
        s.scene.world.insert(new FluidBody({ algorithm: 'SPH', position: [0, 0, 0] }));
        const passes = s.step(1 / 60);
        const { f32 } = lastWrite(s.writes, 'sph_params:');
        expect(f32[at(SPHSimParamsSchema, 'xsph_c')]).toBeCloseTo(0.1);
        // A superfície do líquido na linha do corpo (spec 045, T009): o material padrão leva a do domínio.
        const row = lastWrite(s.writes, 'sph_materials:rows').f32;
        expect(row[at(FluidMaterialRowSchema, 'cohesion_gamma')]).toBeCloseTo(m.cohesionGamma(), 6);
        expect(row[at(FluidMaterialRowSchema, 'adhesion_accel')]).toBeCloseTo(m.adhesionAccel(), 4);
        expect(row[at(FluidMaterialRowSchema, 'adhesion_tangential')]).toBeCloseTo(
            m.adhesionTangential(),
            4,
        );
        expect(f32[at(SPHSimParamsSchema, 'support')]).toBeCloseTo(2 * m.sphSmoothingLength, 6);
        // Com coesão, o passe de normais acompanha cada iteração.
        expect(countPasses(passes, 'SPHFlow.normals')).toBe(countPasses(passes, 'SPHFlow.density'));
        // Em execução: coesão zero desliga o passe no quadro seguinte.
        m.data.cohesion = 0;
        const after = s.step(1 / 60);
        expect(countPasses(after, 'SPHFlow.normals')).toBe(0);
        expect(
            lastWrite(s.writes, 'sph_materials:rows').f32[
                at(FluidMaterialRowSchema, 'cohesion_gamma')
            ],
        ).toBe(0);
    });

    it('padrões: XSPH 0,05, sem coesão nem adesão e sem passe de normais', async () => {
        const s = await sph();
        const passes = s.step(1 / 60);
        const { f32 } = lastWrite(s.writes, 'sph_params:');
        expect(f32[at(SPHSimParamsSchema, 'xsph_c')]).toBeCloseTo(0.05);
        const row = lastWrite(s.writes, 'sph_materials:rows').f32;
        expect(row[at(FluidMaterialRowSchema, 'cohesion_gamma')]).toBe(0);
        expect(row[at(FluidMaterialRowSchema, 'adhesion_accel')]).toBe(0);
        expect(countPasses(passes, 'SPHFlow.normals')).toBe(0);
    });

    it('coesão acima do teto de substeps: grampeada e um aviso só', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const s = await solverScene();
        s.scene.flows.register((ctx) => new SPHFlow(ctx), {
            type: 'SPHFlow',
            phase: 'physics',
            bodyType: 'SPHSchema',
        });
        const m = new ParticlePhysics({ ...OPTIONS, cohesion: 1e6 });
        s.scene.world.insert(m);
        s.scene.world.insert(new FluidBody({ algorithm: 'SPH', position: [0, 0, 0] }));
        s.step(1 / 60);
        s.step(1 / 60);
        const gamma = lastWrite(s.writes, 'sph_materials:rows').f32[
            at(FluidMaterialRowSchema, 'cohesion_gamma')
        ]!;
        expect(gamma).toBeLessThan(m.cohesionGamma());
        expect(gamma).toBeGreaterThan(0);
        expect(warn.mock.calls.filter((c) => String(c[0]).includes('SPHFlow')).length).toBe(1);
        warn.mockRestore();
    });

    it('sem material no World usa os padrões', async () => {
        const s = await sph(false);
        s.step(1 / 60);
        const { f32 } = lastWrite(s.writes, 'sph_materials:rows');
        expect(f32[at(FluidMaterialRowSchema, 'mass')]).toBeCloseTo(
            ParticlePhysics.defaults.particleMass,
            6,
        );
    });
});

describe('PBFFlow — parâmetros do ParticlePhysics', () => {
    async function pbf() {
        const s = await solverScene();
        s.scene.flows.register((ctx) => new PBFFlow(ctx), {
            type: 'PBFFlow',
            phase: 'physics',
            bodyType: 'PBFSchema',
        });
        s.scene.world.insert(new ParticlePhysics(OPTIONS));
        s.scene.world.insert(new FluidBody({ algorithm: 'PBF', position: [0, 0, 0] }));
        return s;
    }

    it('ρ₀, h = 2s, massa e m/ρ₀; s_corr escalado com s²', async () => {
        const s = await pbf();
        s.step(1 / 60);
        const { f32 } = lastWrite(s.writes, 'pbf_params:');
        expect(f32[at(PBFSimParamsSchema, 'h')]).toBeCloseTo(0.08, 6);
        expect(f32[at(PBFSimParamsSchema, 's_corr_k')]).toBeCloseTo(1e-4 * (0.04 / 0.05) ** 2, 9);
        // O volume de repouso da partícula (s³), o mesmo em todo material.
        expect(f32[at(PBFSimParamsSchema, 'mass_over_density')]).toBeCloseTo(
            material.particleMass / 900,
            9,
        );
        // O que é do material (spec 045) está na linha do corpo na tabela do solver.
        const row = lastWrite(s.writes, 'pbf_materials:rows').f32;
        expect(row[at(FluidMaterialRowSchema, 'rest_density')]).toBeCloseTo(900);
        expect(row[at(FluidMaterialRowSchema, 'mass')]).toBeCloseTo(material.particleMass, 6);
        expect(row[at(FluidMaterialRowSchema, 'weight')]).toBe(1);
    });

    it('dois corpos de materiais diferentes: o peso do inverso da massa do mais leve é maior (spec 045)', async () => {
        const s = await pbf();
        const oil = new MechanicalMaterial({ density: 450 });
        s.scene.world.insert(oil);
        s.scene.world.insert(
            new FluidBody({ algorithm: 'PBF', position: [0.5, 0, 0], material: oil }),
        );
        s.step(1 / 60);
        const row = lastWrite(s.writes, 'pbf_materials:rows').f32;
        const stride = FluidMaterialRowSchema.stride / 4;
        expect(row[at(FluidMaterialRowSchema, 'weight')]).toBe(1);
        // O material padrão da cena tem a densidade do ParticlePhysics (900): o de 450 pesa a metade.
        expect(row[stride + at(FluidMaterialRowSchema, 'weight')]).toBe(2);
        expect(row[stride + at(FluidMaterialRowSchema, 'mass')]).toBeCloseTo(
            material.particleMass / 2,
            6,
        );
    });

    it('XSPH, coesão, adesão e suporte h do material (spec 030)', async () => {
        const s = await solverScene();
        s.scene.flows.register((ctx) => new PBFFlow(ctx), {
            type: 'PBFFlow',
            phase: 'physics',
            bodyType: 'PBFSchema',
        });
        const m = new ParticlePhysics({ ...OPTIONS, xsph: 0.02, cohesion: 0.5, adhesion: 0.5 });
        s.scene.world.insert(m);
        s.scene.world.insert(new FluidBody({ algorithm: 'PBF', position: [0, 0, 0] }));
        s.step(1 / 60);
        const { f32 } = lastWrite(s.writes, 'pbf_params:');
        expect(f32[at(PBFSimParamsSchema, 'xsph_c')]).toBeCloseTo(0.02);
        const row = lastWrite(s.writes, 'pbf_materials:rows').f32;
        expect(row[at(FluidMaterialRowSchema, 'cohesion_gamma')]).toBeCloseTo(m.cohesionGamma(), 6);
        expect(row[at(FluidMaterialRowSchema, 'adhesion_accel')]).toBeCloseTo(m.adhesionAccel(), 4);
        expect(f32[at(PBFSimParamsSchema, 'support')]).toBeCloseTo(m.pbfSmoothingLength, 6);
    });

    it('dois líquidos com tensões diferentes: a superfície de cada um na linha dele (spec 045, T009)', async () => {
        const s = await pbf();
        // O óleo com tensão e ângulo próprios; o "sabão" sem tensão nenhuma.
        const oil = new MechanicalMaterial({
            density: 800,
            surfaceTension: 0.03,
            contactAngle: 40,
        });
        const soap = new MechanicalMaterial({ density: 1000 });
        s.scene.world.insert(oil);
        s.scene.world.insert(soap);
        s.scene.world.insert(
            new FluidBody({ algorithm: 'PBF', position: [0.5, 0, 0], material: oil }),
        );
        s.scene.world.insert(
            new FluidBody({ algorithm: 'PBF', position: [-0.5, 0, 0], material: soap }),
        );
        s.step(1 / 60);
        const row = lastWrite(s.writes, 'pbf_materials:rows').f32;
        const u32 = lastWrite(s.writes, 'pbf_materials:rows').u32;
        const stride = FluidMaterialRowSchema.stride / 4;
        const physics = new ParticlePhysics(OPTIONS);
        const liquid = physics.liquidOf(oil);
        // A coesão física do óleo: σ / (ρ₀ s² g), e a adesão por Young–Dupré.
        expect(liquid.cohesion).toBeCloseTo(0.03 / (800 * 0.04 * 0.04 * 9.81), 9);
        expect(liquid.adhesion).toBeCloseTo(
            liquid.cohesion * (1 + Math.cos((40 * Math.PI) / 180)),
            9,
        );
        const want = physics.liquidRow(liquid, 800, Infinity, 'PBF', [SurfacePhysics.defaults], 9);
        expect(row[stride + at(FluidMaterialRowSchema, 'cohesion_gamma')]).toBeCloseTo(
            want.cohesion_gamma,
            6,
        );
        expect(row[stride + at(FluidMaterialRowSchema, 'surface_tension')]).toBeCloseTo(
            want.surface_tension,
            9,
        );
        expect(row[stride + at(FluidMaterialRowSchema, 'wet_cos')]).toBeCloseTo(
            Math.cos((40 * Math.PI) / 180),
            5,
        );
        expect(u32[stride + at(FluidMaterialRowSchema, 'wet_neighbors')]).toBe(
            ParticlePhysics.WET_NEIGHBORS,
        );
        // A gota de óleo fica ancorada na superfície padrão (ele molha: 40° < 90°).
        expect(row[stride + at(FluidMaterialRowSchema, 'wet_pinning')]).toBeGreaterThan(0);
        // O sem tensão: nada; o material padrão (o da cena, sem tensão no OPTIONS) também nada.
        for (const k of [0, 2]) {
            expect(row[k * stride + at(FluidMaterialRowSchema, 'cohesion_gamma')]).toBe(0);
            expect(row[k * stride + at(FluidMaterialRowSchema, 'surface_tension')]).toBe(0);
            expect(u32[k * stride + at(FluidMaterialRowSchema, 'wet_neighbors')]).toBe(0);
        }
    });

    it('vizinhança com raio = h', async () => {
        const s = await pbf();
        s.step(1 / 60);
        expect(lastWrite(s.writes, /ns:pbf:gen\d+:params/).f32[3]).toBeCloseTo(0.08, 6);
    });
});

describe('MPMFlow — parâmetros do ParticlePhysics', () => {
    async function mpm(
        body: () => FluidBody | SoftBody,
        bodyType: string,
        declared?: MechanicalMaterial,
    ) {
        const s = await solverScene();
        s.scene.flows.register((ctx) => new MPMFlow(ctx), {
            type: 'MPMFlow',
            phase: 'physics',
            bodyType,
        });
        s.scene.world.insert(new ParticlePhysics(OPTIONS));
        // O material do corpo entra na cena antes dele.
        if (declared !== undefined) s.scene.world.insert(declared);
        s.scene.world.insert(body());
        return s;
    }

    it('fluido: material_id 2, massa/volume/K do material, grade 2s pelo domínio', async () => {
        const s = await mpm(
            () => new FluidBody({ algorithm: 'MPM', position: [0, 0, 0] }),
            'MPMFluidSchema',
        );
        const passes = s.step(1 / 60);
        const { f32, u32 } = lastWrite(s.writes, 'mpm_params:');
        const P = MPMSimParamsSchema;
        expect(f32[at(P, 'particle_volume')]).toBeCloseTo(material.particleVolume, 9);
        expect(u32[at(P, 'grid_x')]).toBe(Math.ceil(2 / 0.08 - 1e-9));
        expect(f32[at(P, 'grid_origin')]).toBe(-1);
        expect(f32[at(P, 'cell_size')]).toBeCloseTo(0.08, 6);
        expect(u32[at(P, 'material_id')]).toBe(2);
        // O que é do material (spec 045) está na linha do corpo na tabela do solver.
        const row = lastWrite(s.writes, 'mpm_materials:rows').f32;
        expect(row[at(MPMMaterialRowSchema, 'mass')]).toBeCloseTo(material.particleMass, 6);
        expect(row[at(MPMMaterialRowSchema, 'bulk_modulus')]).toBeCloseTo(material.bulkModulus, 0);
        expect(row[at(MPMMaterialRowSchema, 'viscosity')]).toBeCloseTo(material.viscosity, 6);
        const substeps = ParticlePhysics.substepsFor(1 / 60, material.mpmStableDt);
        expect(u32[at(MPMSimParamsSchema, 'substep_count')]).toBe(substeps);
        expect(countPasses(passes, 'MPMFlow.p2g')).toBe(substeps);
    });

    it('sólido: material_id 0 e Lamé do material', async () => {
        const s = await mpm(
            () => new SoftBody({ algorithm: 'MPM', position: [0, 0, 0] }),
            'MPMSoftSchema',
        );
        s.step(1 / 60);
        const { u32 } = lastWrite(s.writes, 'mpm_params:');
        expect(u32[at(MPMSimParamsSchema, 'material_id')]).toBe(0);
        const row = lastWrite(s.writes, 'mpm_materials:rows').f32;
        expect(row[at(MPMMaterialRowSchema, 'mu')]).toBeCloseTo(material.lame.mu, 0);
        expect(row[at(MPMMaterialRowSchema, 'lambda')]).toBeCloseTo(material.lame.lambda, 0);
    });

    it('corpo com material: a linha dele leva a massa pela densidade e o Lamé do material (spec 045)', async () => {
        // A borracha sem o quique: o MPM não o lê (spec 045, T058).
        const rubber = new MechanicalMaterial({
            density: 1100,
            youngModulus: 5e6,
            poissonRatio: 0.48,
            friction: 0.9,
        });
        const s = await mpm(
            () => new SoftBody({ algorithm: 'MPM', position: [0, 0, 0], material: rubber }),
            'MPMSoftSchema',
            rubber,
        );
        s.step(1 / 60);
        const row = lastWrite(s.writes, 'mpm_materials:rows').f32;
        const [mu, lambda] = lameOf(5e6, 0.48);
        expect(row[at(MPMMaterialRowSchema, 'mass')]).toBeCloseTo(
            1100 * material.particleVolume,
            6,
        );
        expect(row[at(MPMMaterialRowSchema, 'mu')]! / mu).toBeCloseTo(1, 5);
        expect(row[at(MPMMaterialRowSchema, 'lambda')]! / lambda).toBeCloseTo(1, 5);
    });
});

describe('o atalho do material único (spec 045, T017)', () => {
    async function sph() {
        const s = await solverScene();
        s.scene.flows.register((ctx) => new SPHFlow(ctx), {
            type: 'SPHFlow',
            phase: 'physics',
            bodyType: 'SPHSchema',
        });
        s.scene.world.insert(new ParticlePhysics(OPTIONS));
        s.scene.world.insert(new FluidBody({ algorithm: 'SPH', position: [0, 0, 0] }));
        return s;
    }
    const mixed = (s: Awaited<ReturnType<typeof sph>>): number =>
        lastWrite(s.writes, 'sph_params:').u32[at(SPHSimParamsSchema, 'mixed_materials')]!;

    it('um material só entre os corpos: o laço dos vizinhos não lê o material do vizinho', async () => {
        const s = await sph();
        // Dois corpos sem material: os dois com o padrão da cena.
        s.scene.world.insert(new FluidBody({ algorithm: 'SPH', position: [0.5, 0, 0] }));
        s.step(1 / 60);
        expect(mixed(s)).toBe(0);
    });

    it('um corpo de outro material entra: o solver passa a ler o material de cada vizinho', async () => {
        const s = await sph();
        s.step(1 / 60);
        expect(mixed(s)).toBe(0);
        const oil = new MechanicalMaterial(MechanicalMaterial.OIL);
        s.scene.world.insert(oil);
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: [0.5, 0, 0], material: oil }),
        );
        s.step(1 / 60);
        expect(mixed(s)).toBe(1);
    });
});
