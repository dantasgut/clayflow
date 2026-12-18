/**
 * O depósito das partículas num volume (spec 047, T049, T053): o recurso (o que aceita e recusa), a soma em ponto fixo
 * da referência na mesma representação dos kernels (`reference/deposit.ts`) e os programas montados.
 */
import { describe, expect, it } from 'vitest';
import { FogVolume } from '../../../media/FogVolume';
import { ParticleSystem } from '../../ParticleSystem';
import { particleAttributes } from '../../ParticleAttributes';
import {
    DEPOSIT_KELVIN_UNIT,
    DEPOSIT_SCALE,
    depositMass,
    depositResolve,
    depositSums,
    type DepositGrid,
} from '../../reference/deposit';
import { ParticleDeposit } from '../ParticleDeposit';
import { particleDepositOf, particleDepositResolve } from '../shaders';

const system = (): ParticleSystem => new ParticleSystem({ capacity: 16 });
const fog = (full: boolean): FogVolume =>
    new FogVolume({ shape: { box: [2, 2, 2] }, density: { grid: { size: [5, 5, 5], full } } });

describe('ParticleDeposit (spec 047, T049)', () => {
    it('os valores padrão: só a densidade, uma unidade por partícula', () => {
        const d = new ParticleDeposit({ from: system(), to: fog(false) });
        expect(d.data).toEqual({ amount: 1, temperature: 0 });
        expect(d.temperature).toBe(false);
        expect(d.color).toBe(false);
        expect(d.getDescriptors()).toHaveLength(0);
    });

    it('recusa o volume sem grade, a temperatura e a cor sem a grade que as guarda, e a quantidade negativa', () => {
        expect(() => new ParticleDeposit({ from: system(), to: new FogVolume() })).toThrow(/grade/);
        expect(
            () => new ParticleDeposit({ from: system(), to: fog(false), fields: ['temperature'] }),
        ).toThrow(/grid\.full/);
        expect(
            () => new ParticleDeposit({ from: system(), to: fog(false), fields: ['color'] }),
        ).toThrow(/grid\.full/);
        expect(() => new ParticleDeposit({ from: system(), to: fog(true), amount: -1 })).toThrow(
            /amount/,
        );
        const full = new ParticleDeposit({
            from: system(),
            to: fog(true),
            fields: ['density', 'temperature', 'color'],
            amount: 0.5,
            temperature: 900,
        });
        expect(full.temperature && full.color).toBe(true);
        expect(full.data).toEqual({ amount: 0.5, temperature: 900 });
    });

    it('os programas: o depósito lê a cor e a temperatura pelo módulo dos atributos; a resolução zera as somas', () => {
        const plain = particleDepositOf(particleAttributes().look);
        expect(particleDepositOf(particleAttributes().look)).toBe(plain);
        expect(plain.source).toContain('atomicAdd(&pd_sums[at], fixed_from_f32(w, PD_SCALE))');
        expect(plain.source).toContain(`const PD_SCALE: f32 = ${DEPOSIT_SCALE}.0;`);
        expect(plain.source).toContain(`const PD_KELVIN_UNIT: f32 = ${DEPOSIT_KELVIN_UNIT}.0;`);
        expect(particleDepositOf(particleAttributes(['temperature']).look)).not.toBe(plain);
        expect(particleDepositResolve.source).toContain('atomicExchange(&pd_sums[at], 0)');
    });
});

describe('a soma em ponto fixo do depósito (a referência na mesma representação)', () => {
    const grid: DepositGrid = { extent: [1, 1, 1], size: [5, 5, 5] };

    it('uma partícula no meio de uma célula: um oitavo do peso em cada um dos oito nós', () => {
        const sums = depositSums(grid, [{ position: [0.25, 0.25, 0.25] }]);
        const filled = [...sums].filter((_, i) => i % 5 === 0 && sums[i] !== 0);
        expect(filled).toHaveLength(8);
        for (const v of filled) expect(v).toBe(DEPOSIT_SCALE / 8);
    });

    it('a massa da grade é a quantidade vezes as partículas dentro da caixa; a de fora não deposita', () => {
        const particles = Array.from({ length: 500 }, (_, i) => ({
            position: [
                Math.sin(i * 12.9898) * 0.95,
                Math.sin(i * 78.233) * 0.95,
                Math.sin(i * 37.719) * 0.95,
            ] as [number, number, number],
        }));
        const amount = 0.02;
        const inside = depositResolve(grid, depositSums(grid, particles), amount);
        const mass = depositMass(grid, inside, 5);
        // Cada parcela arredonda a 1/16384 de partícula: oito por partícula, o erro médio é nulo.
        expect(Math.abs(mass - 500 * amount) / (500 * amount)).toBeLessThan(2e-4);
        const outside = depositSums(grid, [{ position: [1.5, 0, 0] }, { position: [0, -1.01, 0] }]);
        expect(outside.every((v) => v === 0)).toBe(true);
    });

    it('a temperatura e a cor são as médias pelo peso; o nó vazio fica a 0 K e branco', () => {
        const at = [0.25, 0.25, 0.25] as const;
        const out = depositResolve(
            grid,
            depositSums(grid, [
                { position: at, kelvin: 1000, color: [1, 0, 0] },
                { position: at, kelvin: 2000, color: [0, 0, 1] },
            ]),
            1,
        );
        let filled = 0;
        for (let node = 0; node < 125; node++) {
            const cell = out.subarray(node * 5, node * 5 + 5);
            if (cell[0]! > 0) {
                filled++;
                expect(cell[1]).toBeCloseTo(1500, 0);
                expect([cell[2], cell[3], cell[4]]).toEqual([0.5, 0, 0.5]);
            } else expect([...cell]).toEqual([0, 0, 1, 1, 1]);
        }
        expect(filled).toBe(8);
    });

    it('a soma não depende da ordem das partículas', () => {
        const particles = Array.from({ length: 64 }, (_, i) => ({
            position: [Math.cos(i) * 0.8, Math.sin(i * 1.7) * 0.8, Math.cos(i * 0.3) * 0.8] as [
                number,
                number,
                number,
            ],
            kelvin: 300 + 20 * i,
        }));
        const forward = depositSums(grid, particles);
        const backward = depositSums(grid, [...particles].reverse());
        expect([...backward]).toEqual([...forward]);
    });
});
