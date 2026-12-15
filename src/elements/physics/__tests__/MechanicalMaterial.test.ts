/**
 * O material mecânico (spec 045, R2 e R3): as propriedades em unidades físicas gravadas nas unidades do solve, a
 * conferência do domínio físico na criação, a regra de combinação no contato e o registro em pool.
 */
import { describe, expect, it } from 'vitest';
import {
    MATERIAL_COMBINE,
    MechanicalMaterial,
    MechanicalMaterialSchema,
    combineMaterial,
    lameOf,
    mpmLawOf,
    MPM_LAW,
} from '../material';
import { workHarness } from '../../gpu/__tests__/helpers/workHarness';
import { defaultMaterialByEvent } from '../material/defaultMaterial';
import {
    bodyMaterial,
    bodyMaterialResources,
    bodyRecord,
    fluidMaterial,
    fluidMaterialRows,
} from '../material/shaders';
import { ParticlePhysics } from '../ParticlePhysics';
import bodyRecordSource from '../../gpu/wgsl/math/body_record.wgsl?raw';

describe('MechanicalMaterial', () => {
    it('o padrão documentado: água em densidade, E = 50 kPa, ν = 0,3, atrito 0,5, restituição 0,2', () => {
        const d = MechanicalMaterial.defaults.data;
        expect(d).toMatchObject({
            density: 1000,
            young_modulus: 5e4,
            poisson_ratio: 0.3,
            static_friction: 0.5,
            dynamic_friction: 0.5,
            restitution: 0.2,
            linear_damping: 0.05,
            angular_damping: 0.05,
            viscosity: 0.01,
            surface_tension: 0,
            yield_stress: 0,
            fracture_stress: 0,
            friction_combine: MATERIAL_COMBINE.geometric,
            restitution_combine: MATERIAL_COMBINE.max,
        });
        expect(d.contact_angle).toBeCloseTo(Math.PI / 2, 12);
    });

    it('os parâmetros de Lamé saem do módulo de Young e do Poisson', () => {
        const [mu, lambda] = lameOf(2e11, 0.3);
        expect(mu).toBeCloseTo(2e11 / 2.6, 0);
        expect(lambda).toBeCloseTo((2e11 * 0.3) / (1.3 * 0.4), 0);
        const steel = new MechanicalMaterial(MechanicalMaterial.STEEL);
        expect(steel.data.lame_mu).toBe(mu);
        expect(steel.data.lame_lambda).toBe(lambda);
        // O material quase incompressível: λ muito maior que μ.
        const rubber = new MechanicalMaterial(MechanicalMaterial.RUBBER);
        expect(rubber.data.lame_lambda / rubber.data.lame_mu).toBeGreaterThan(20);
    });

    it('os ângulos entram em graus e são gravados em radianos; `options()` devolve as unidades de autoria', () => {
        const sand = new MechanicalMaterial(MechanicalMaterial.SAND);
        expect(sand.data.friction_angle).toBeCloseTo((35 * Math.PI) / 180, 12);
        expect(sand.options().frictionAngle).toBeCloseTo(35, 10);
        const m = new MechanicalMaterial({ contactAngle: 30 });
        expect(m.data.contact_angle).toBeCloseTo(Math.PI / 6, 12);
        expect(m.options().contactAngle).toBeCloseTo(30, 10);
    });

    it('`friction` dá o estático e o dinâmico; cada um pode ser dado à parte', () => {
        expect(new MechanicalMaterial({ friction: 0.7 }).data).toMatchObject({
            static_friction: 0.7,
            dynamic_friction: 0.7,
        });
        expect(
            new MechanicalMaterial({ staticFriction: 0.9, dynamicFriction: 0.6 }).data,
        ).toMatchObject({ static_friction: 0.9, dynamic_friction: 0.6 });
    });

    it.each([
        ['densidade nula', { density: 0 }],
        ['densidade negativa', { density: -1 }],
        ['Poisson 0,5 (incompressível: λ infinito)', { poissonRatio: 0.5 }],
        ['Poisson −1', { poissonRatio: -1 }],
        ['Young nulo', { youngModulus: 0 }],
        ['atrito negativo', { friction: -0.1 }],
        ['estático menor que o dinâmico', { staticFriction: 0.2, dynamicFriction: 0.5 }],
        ['restituição negativa', { restitution: -0.1 }],
        ['restituição acima de 1', { restitution: 1.1 }],
        ['viscosidade negativa', { viscosity: -1 }],
        ['amortecimento negativo', { linearDamping: -1 }],
        ['ângulo de contato acima de 180°', { contactAngle: 181 }],
        ['ângulo de atrito interno de 90°', { frictionAngle: 90 }],
        ['tensão de escoamento negativa', { yieldStress: -1 }],
        ['valor não finito', { density: Number.NaN }],
    ])('fora do domínio físico é erro na criação: %s', (_name, options) => {
        expect(() => new MechanicalMaterial(options)).toThrow(RangeError);
        expect(() => new MechanicalMaterial(options)).toThrow(/fora do domínio físico/);
    });

    it('`set` troca só o que foi dado, com a mesma conferência, e refaz os derivados', () => {
        const m = new MechanicalMaterial({ density: 500, youngModulus: 1e6, poissonRatio: 0.2 });
        m.set({ youngModulus: 2e6 });
        expect(m.data.density).toBe(500);
        expect(m.data.lame_mu).toBe(lameOf(2e6, 0.2)[0]);
        expect(() => {
            m.set({ poissonRatio: 0.5 });
        }).toThrow(RangeError);
        expect(m.data.poisson_ratio).toBe(0.2);
    });

    it('combinação no contato: média geométrica no atrito e o maior na restituição, por padrão', () => {
        const a = new MechanicalMaterial({ friction: 0.9, restitution: 0.8 });
        const b = new MechanicalMaterial({ friction: 0.4, restitution: 0.1 });
        const ab = a.contactWith(b);
        expect(ab.friction).toBeCloseTo(Math.sqrt(0.9 * 0.4), 12);
        expect(ab.restitution).toBe(0.8);
        // Simétrica: o par não depende de quem é o primeiro.
        expect(b.contactWith(a)).toEqual(ab);
    });

    it('regras diferentes nos dois materiais: vale a de maior código', () => {
        const ice = new MechanicalMaterial({ friction: 0.05, frictionCombine: 'min' });
        const rubber = new MechanicalMaterial({ friction: 0.9 });
        expect(MATERIAL_COMBINE.min).toBeGreaterThan(MATERIAL_COMBINE.geometric);
        expect(ice.contactWith(rubber).friction).toBe(0.05);
        expect(rubber.contactWith(ice).friction).toBe(0.05);
        expect(combineMaterial('average', 0.2, 0.6)).toBeCloseTo(0.4, 12);
        expect(combineMaterial('multiply', 0.5, 0.5)).toBe(0.25);
        expect(combineMaterial('max', 0.2, 0.6)).toBe(0.6);
    });

    it('o registro: 100 bytes, um por material, em pool; o dado chega à GPU nas unidades do solve', () => {
        expect(MechanicalMaterialSchema.stride).toBe(100);
        const h = workHarness();
        const water = new MechanicalMaterial(MechanicalMaterial.WATER);
        const steel = new MechanicalMaterial(MechanicalMaterial.STEEL);
        h.world.insert(water);
        const id = h.world.insert(steel);
        h.frame();
        expect(h.resources.poolCount('MechanicalMaterial')).toBe(2);
        const slot = h.resources.poolSlotOf('MechanicalMaterial', id)!;
        expect(slot).toBe(1);
        const bytes = h.bytesOf(h.resources.poolBufferSpec('MechanicalMaterial')!);
        const f32 = new Float32Array(
            bytes.buffer,
            bytes.byteOffset + slot * MechanicalMaterialSchema.stride,
            25,
        );
        expect(f32[MechanicalMaterialSchema.offsetOf('density') / 4]).toBe(7850);
        expect(f32[MechanicalMaterialSchema.offsetOf('lame_mu') / 4]).toBeCloseTo(
            Math.fround(lameOf(2e11, 0.3)[0]),
            0,
        );
        expect(f32[MechanicalMaterialSchema.offsetOf('yield_stress') / 4]).toBe(2.5e8);
        const u32 = new Uint32Array(
            bytes.buffer,
            bytes.byteOffset + slot * MechanicalMaterialSchema.stride,
            25,
        );
        expect(u32[MechanicalMaterialSchema.offsetOf('friction_combine') / 4]).toBe(
            MATERIAL_COMBINE.geometric,
        );
    });
});

describe('o material padrão da cena (spec 045, R2)', () => {
    it('entra na montagem da cena, no slot 0 do pool, e é o que `MechanicalMaterial.of` devolve', () => {
        const h = workHarness();
        expect(MechanicalMaterial.of(h.world)).toBe(MechanicalMaterial.defaults);
        const stop = defaultMaterialByEvent(h.world, h.events);
        const material = MechanicalMaterial.of(h.world);
        expect(material.sceneDefault).toBe(true);
        const id = h.world.entityIdOfResource(material)!;
        // Um material do autor entra depois: o padrão fica no slot que os programas leem (`MATERIAL_DEFAULT`).
        h.world.insert(new MechanicalMaterial(MechanicalMaterial.STEEL));
        expect(h.resources.poolSlotOf('MechanicalMaterial', id)).toBe(0);
        expect(/const MATERIAL_DEFAULT: u32 = (\d+)u;/.exec(bodyRecordSource)![1]).toBe('0');
        stop();
        expect(h.world.entityIdOfResource(material)).toBeUndefined();
    });

    it('as propriedades de material do ParticlePhysics da cena valem para o padrão (compatibilidade)', () => {
        const h = workHarness();
        defaultMaterialByEvent(h.world, h.events);
        const material = MechanicalMaterial.of(h.world);
        expect(material.options()).toMatchObject({
            density: 1000,
            viscosity: 0.01,
            restitution: 0.2,
        });
        const physics = new ParticlePhysics({
            restDensity: 900,
            viscosity: 0.02,
            restitution: 0.3,
            youngModulus: 2e5,
            poissonRatio: 0.4,
        });
        h.world.insert(physics);
        h.frame();
        expect(material.options()).toMatchObject({
            density: 900,
            viscosity: 0.02,
            restitution: 0.3,
            youngModulus: 2e5,
            poissonRatio: 0.4,
        });
        // O que o padrão tem e o ParticlePhysics não dá fica como documentado.
        expect(material.options().linearDamping).toBe(0.05);
        h.world.remove(physics);
        h.frame();
        expect(material.options().density).toBe(1000);
    });

    it('o módulo `body_material` lê os registros e os materiais pelos pools da cena, sem fonte privada', () => {
        expect(bodyMaterialResources.records.resource.provider).toEqual({ pool: 'BodyRecord' });
        expect(bodyMaterialResources.materials.resource.provider).toEqual({
            pool: 'MechanicalMaterial',
        });
        expect(bodyRecord.requires).toContain(bodyMaterialResources.records);
        expect(bodyMaterial.requires).toEqual([bodyRecord, bodyMaterialResources.materials]);
        // A tabela por corpo de um solver de fluido é do estágio (fonte privada) e a única ligação que a leitura do
        // material custa a um programa: a linha é a do registro do corpo, que a partícula guarda no bloco.
        expect(fluidMaterialRows.resource.provider).toBe('private');
        expect(fluidMaterial.requires).toEqual([fluidMaterialRows]);
    });
});

describe('a lei do sólido do MPM pelo material (spec 045, T081)', () => {
    it('a neve, von Mises, Drucker-Prager e a elástica, com os parâmetros na linha', () => {
        const snow = mpmLawOf(new MechanicalMaterial(MechanicalMaterial.SNOW).data);
        expect(snow.law).toBe(MPM_LAW.snow);
        expect(snow.plastic_a).toBeCloseTo(2.5e-2, 6);
        expect(snow.plastic_b).toBeCloseTo(7.5e-3, 6);
        expect(snow.plastic_c).toBe(10);
        const steel = mpmLawOf(new MechanicalMaterial({ yieldStress: 2.5e8, hardening: 1e9 }).data);
        expect(steel).toEqual({
            law: MPM_LAW.vonMises,
            plastic_a: 2.5e8,
            plastic_b: 1e9,
            plastic_c: 0,
        });
        // O cone casado com Mohr-Coulomb em deformação plana: α = √2·tan φ / √(9 + 12 tan² φ); o vértice c·cot φ.
        const sand = mpmLawOf(new MechanicalMaterial({ frictionAngle: 30, cohesion: 100 }).data);
        expect(sand.law).toBe(MPM_LAW.druckerPrager);
        const t = Math.tan(Math.PI / 6);
        expect(sand.plastic_a).toBeCloseTo((Math.SQRT2 * t) / Math.sqrt(9 + 12 * t * t), 5);
        expect(sand.plastic_b).toBeCloseTo(100 / Math.tan(Math.PI / 6), 3);
        expect(mpmLawOf(new MechanicalMaterial().data).law).toBe(MPM_LAW.elastic);
    });

    it('a neve com um limite só completa o outro com o de Stomakhin; uma lei por material; a coesão pede o atrito', () => {
        const d = new MechanicalMaterial({ criticalStretch: 0.01 }).data;
        expect(d.critical_compression).toBeCloseTo(2.5e-2, 6);
        expect(d.critical_stretch).toBeCloseTo(0.01, 6);
        expect(() => new MechanicalMaterial({ yieldStress: 1e6, frictionAngle: 30 })).toThrow(
            /uma lei de plasticidade por material/,
        );
        expect(() => new MechanicalMaterial({ cohesion: 50 })).toThrow(/a coesão pede o ângulo/);
        expect(() => new MechanicalMaterial({ criticalCompression: 1 })).toThrow(
            /criticalCompression/,
        );
        // A troca por `set` mantém a conferência e devolve os limites em unidades de autoria.
        const m = new MechanicalMaterial(MechanicalMaterial.SNOW);
        expect(m.options().criticalCompression).toBeCloseTo(2.5e-2, 6);
        expect(() => m.set({ yieldStress: 1e5 })).toThrow(/uma lei/);
    });
});
