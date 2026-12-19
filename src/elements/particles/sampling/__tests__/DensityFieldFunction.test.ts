import { describe, expect, it } from 'vitest';
import { bindPoints } from '../../../../scene/shaders/bindPoints';
import { composeWgsl } from '../../../../scene/shaders/composeWgsl';
import { particleAttributes } from '../../ParticleAttributes';
import { DEFAULT_WALK_STEPS, ParticleSystem } from '../../ParticleSystem';
import { hydrogenNorm } from '../../reference/hydrogen';
import { densityFieldPoint, densityWalk, densityWalkFor } from '../../shaders';
import { DensityFieldFunction } from '../DensityFieldFunction';
import { HydrogenOrbital, OrbitalMix } from '../HydrogenOrbital';

// O ponto `density_field`, as funções prontas do hidrogênio e a opção `sample` do sistema (spec 047, T100–T104).

const RING = `
fn density_field_fn(x: vec3f, time: f32, data: DensityFieldFnParams) -> vec2f {
    return vec2f(exp(-abs(length(x) - data.radius)), 0.0);
}`;

describe('density_field: o ponto, o caminhante e as funções prontas (spec 047, fase I)', () => {
    it('o caminhante pronto amostra a densidade uniforme; a função do autor toma o lugar dela', () => {
        const ready = composeWgsl(densityWalk).spec.source;
        expect(ready).toContain('fn density_walk_main');
        expect(ready).toContain('return vec2f(1.0, 0.0);');
        expect(ready).toContain('density_field_fn_params(effect_step.field_slot)');
        expect(ready).toContain('random_seed(RANDOM_STREAM_WALK, i, bitcast<u32>(t))');
        const fn = new DensityFieldFunction({
            code: RING,
            params: { radius: 'f32' },
            values: { radius: 2 },
        });
        const bound = composeWgsl(
            bindPoints(densityWalk, new Map([[densityFieldPoint, fn.module]])),
        ).spec.source;
        expect(bound).toContain('data.radius');
        expect(bound).not.toContain('return vec2f(1.0, 0.0);');
        // O caminhante do layout com cor grava a fase no atributo; sem ela, só no registro.
        const colored = composeWgsl(densityWalkFor(particleAttributes(['color']))).spec.source;
        expect(colored).toContain('o.color = color;');
        expect(ready).not.toContain('o.color = color;');
        expect(ready).toContain('q.color = density_field_phase_color(psi);');
    });

    it('o orbital do hidrogênio: os números quânticos e a normalização nos valores; o programa das funções incluído', () => {
        const orbital = new HydrogenOrbital({ n: 3, l: 2, m: -1, bohr: 0.5, real: true });
        expect(orbital.quantum).toEqual({ n: 3, l: 2, m: -1 });
        expect(orbital.values).toMatchObject({ n: 3, l: 2, m: -1, real: 1, bohr: 0.5 });
        expect(orbital.values.norm).toBeCloseTo(hydrogenNorm(3, 2, -1, 0.5), 12);
        expect(orbital.meanRadius).toBe(0.25 * (27 - 6));
        const source = composeWgsl(
            bindPoints(densityWalk, new Map([[densityFieldPoint, orbital.module]])),
        ).spec.source;
        expect(source).toContain('fn hydrogen_psi(');
        expect(source).toContain('fn hydrogen_laguerre(');
        expect(source).toContain('const HYDROGEN_MAX_N: u32 = 8u;');
        expect(() => new HydrogenOrbital({ n: 2, l: 2, m: 0 })).toThrow(/l /);
        expect(() => new HydrogenOrbital({ n: 1, l: 0, m: 0, bohr: 0 })).toThrow(/bohr/);
        expect(new HydrogenOrbital({ n: 1, l: 0, m: 0 }).values.real).toBe(0);
    });

    it('o mesmo campo como densidade de névoa: as opções de `FogVolume({ density })`', () => {
        const fog = new HydrogenOrbital({ n: 2, l: 1, m: 0 }).fog(50, [1, 2, 3]);
        expect(fog.code).toContain(
            'fn density_fn(p: WorldPoint, time: f32, data: DensityFnParams) -> f32',
        );
        expect(fog.code).toContain('world_point_value(p) - data.center');
        expect(fog.values).toMatchObject({ n: 2, l: 1, m: 0, gain: 50, center: [1, 2, 3] });
        expect(fog.requires?.map((m) => m.name)).toEqual(['hydrogen_orbital']);
    });

    it('a mistura de dois estados: os pesos, as energias e a frequência da diferença delas', () => {
        const mix = new OrbitalMix({
            a: { n: 1, l: 0, m: 0 },
            b: { n: 2, l: 1, m: 0 },
            weight: 0.25,
            rate: 4,
        });
        expect(mix.values).toMatchObject({ energy_a: -0.5, energy_b: -0.125, rate: 4 });
        expect(mix.values.weight_a).toBeCloseTo(Math.sqrt(0.75), 12);
        expect(mix.values.weight_b).toBeCloseTo(0.5, 12);
        expect(mix.frequency).toBeCloseTo(0.375 * 4, 12);
        expect(
            () => new OrbitalMix({ a: { n: 1, l: 0, m: 0 }, b: { n: 2, l: 1, m: 0 }, weight: 2 }),
        ).toThrow(/weight/);
        expect(() => new OrbitalMix({ a: { n: 1, l: 1, m: 0 }, b: { n: 2, l: 1, m: 0 } })).toThrow(
            /l /,
        );
    });

    it('a opção `sample` do sistema: os padrões e a conferência', () => {
        const system = new ParticleSystem({ capacity: 16, sample: { stepSize: 0.5 } });
        expect(system.sample).toEqual({
            stepSize: 0.5,
            steps: DEFAULT_WALK_STEPS,
            center: [0, 0, 0],
            phaseColor: true,
        });
        expect(new ParticleSystem({ capacity: 16 }).sample).toBeUndefined();
        expect(
            new ParticleSystem({
                capacity: 16,
                sample: { stepSize: 1, steps: 8, center: [1, 2, 3], phaseColor: false },
            }).sample,
        ).toEqual({ stepSize: 1, steps: 8, center: [1, 2, 3], phaseColor: false });
        expect(() => new ParticleSystem({ capacity: 16, sample: { stepSize: 0 } })).toThrow(
            /stepSize/,
        );
        expect(
            () => new ParticleSystem({ capacity: 16, sample: { stepSize: 1, steps: 65 } }),
        ).toThrow(/steps/);
    });
});
