import { describe, expect, it } from 'vitest';
import { composeWgsl } from '../../../../scene/shaders/composeWgsl';
import { pairStep } from '../shaders';
import { BOLTZMANN, Thermostat } from '../Thermostat';

// O termostato de Langevin (spec 047, T080): os valores e o passo O do BAOAB no programa do passo.

describe('Thermostat (spec 047, T080)', () => {
    it('a energia térmica alvo é k_B·T: a constante do SI por padrão, 1 nas unidades reduzidas', () => {
        const kelvin = new Thermostat({ temperature: 300 });
        expect(kelvin.data.boltzmann).toBe(BOLTZMANN);
        expect(kelvin.data.friction).toBe(1);
        expect(kelvin.energy).toBeCloseTo(300 * 1.380649e-23, 30);
        expect(new Thermostat({ temperature: 0.85, friction: 2, boltzmann: 1 }).energy).toBe(0.85);
    });

    it('recusa valores negativos ou não finitos', () => {
        expect(() => new Thermostat({ temperature: -1 })).toThrow(/temperature/);
        expect(() => new Thermostat({ temperature: 1, friction: Number.NaN })).toThrow(/friction/);
        expect(() => new Thermostat({ temperature: 1, boltzmann: -1 })).toThrow(/boltzmann/);
    });

    it('o passo do termostato fica entre as duas metades da posição (BAOAB), com o sorteio do motor', () => {
        const source = composeWgsl(pairStep).spec.source;
        const move = source.slice(
            source.indexOf('fn pair_move_main'),
            source.indexOf('fn pair_forces_main'),
        );
        const kick = move.indexOf('pair_kick(i)');
        const half = move.indexOf('p.pos.xyz + 0.5 * dt * v');
        const noise = move.indexOf('pair_thermostat(');
        const rest = move.indexOf('pair_bound(x + 0.5 * dt * v');
        expect(kick).toBeGreaterThan(0);
        expect(half).toBeGreaterThan(kick);
        expect(noise).toBeGreaterThan(half);
        expect(rest).toBeGreaterThan(noise);
        // A variância do sorteio: (1 − c²)·k_B·T/m; o fluxo de sorteios próprio.
        expect(source).toContain('sqrt((1.0 - c * c) * pair.thermo.y / mass)');
        expect(source).toContain('random_seed(RANDOM_STREAM_THERMOSTAT, i, step)');
    });
});
