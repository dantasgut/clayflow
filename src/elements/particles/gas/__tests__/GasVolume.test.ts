import { describe, expect, it } from 'vitest';
import { composeWgsl } from '../../../../scene/shaders/composeWgsl';
import { BRICK_VOXELS, brickDataLayout } from '../../../gpu/shaders/bricks';
import { FogVolume } from '../../../media/FogVolume';
import { GasField } from '../../../physics/forcefields/GasField';
import { ParticleSystem } from '../../ParticleSystem';
import { ParticleDeposit } from '../../deposit/ParticleDeposit';
import { GasVolume } from '../GasVolume';
import { gasBricksPerAxis, gasBufferWords, GAS_WORDS } from '../schemas';
import { gasAdvect, gasContent, gasFog, gasLinks, gasMark, gasPressure } from '../shaders';

// O volume de gás (spec 047, T057, T064): a grade, as capacidades, os descritores e os programas compostos.

const fog = (box: [number, number, number] = [2, 3, 2]): FogVolume =>
    new FogVolume({ shape: { box }, density: { grid: { size: [9, 13, 9], full: true } } });

describe('GasVolume (spec 047, T057)', () => {
    it('a grade vem da caixa do volume de névoa e do lado do voxel', () => {
        const gas = new GasVolume({ volume: fog(), voxel: 0.0625 });
        expect(gas.data.size).toEqual([32, 48, 32]);
        // O padrão do voxel: o maior lado da caixa em 64.
        expect(new GasVolume({ volume: fog() }).data.voxel).toBeCloseTo(3 / 64, 12);
        expect(new GasVolume({ volume: fog() }).data.size).toEqual([43, 64, 43]);
    });

    it('a capacidade é a fração pedida dos blocos da caixa, com o bloco de folga do lado de lá', () => {
        expect(gasBricksPerAxis([32, 48, 32])).toEqual([5, 7, 5]);
        expect(gasBricksPerAxis([33, 7, 8])).toEqual([5, 1, 2]);
        const full = new GasVolume({ volume: fog(), voxel: 0.0625, occupancy: 1 });
        expect(full.capacity.bricks).toBe(175);
        // A tabela com no máximo ¼ dos baldes ocupados, potência de dois.
        expect(full.capacity.table).toBe(1024);
        expect(new GasVolume({ volume: fog(), voxel: 0.0625 }).capacity.bricks).toBe(88);
        expect(new GasVolume({ volume: fog([0.2, 0.2, 0.2]), voxel: 0.1 }).capacity.bricks).toBe(8);
    });

    it('os descritores: o uniform, a tabela e o estado em duas fatias que giram na gravação, as fontes e as medidas', () => {
        const gas = new GasVolume({ volume: fog(), voxel: 0.0625, occupancy: 1 });
        const words = gasBufferWords(gas.capacity);
        expect(words.table).toBe(brickDataLayout(gas.capacity).end);
        expect(words.state).toBe(175 * BRICK_VOXELS * GAS_WORDS);
        const byId = new Map(gas.getDescriptors().map((d) => [d.id, d]));
        expect([...byId.keys()]).toEqual(['params', 'table', 'state', 'sources', 'stats']);
        expect(byId.get('table')?.history).toEqual({ depth: 2, rotate: 'write' });
        expect(byId.get('state')?.history).toEqual({ depth: 2, rotate: 'write' });
        expect(byId.get('state')?.count).toBe(words.state);
        expect(byId.get('sources')?.history).toBeUndefined();
        expect(byId.get('sources')?.count).toBe(words.sources);
    });

    it('recusa o que não é uma caixa com grade, e os valores fora da faixa', () => {
        expect(() => new GasVolume({ volume: new FogVolume({ shape: { sphere: 1 } }) })).toThrow(
            /caixa/,
        );
        expect(
            () => new GasVolume({ volume: new FogVolume({ shape: { box: [1, 1, 1] } }) }),
        ).toThrow(/grade/);
        const volume = fog();
        expect(() => new GasVolume({ volume, voxel: 0 })).toThrow(/voxel/);
        expect(() => new GasVolume({ volume, voxel: 0.0001 })).toThrow(/alcance/);
        expect(() => new GasVolume({ volume, occupancy: 0 })).toThrow(/occupancy/);
        expect(() => new GasVolume({ volume, iterations: 0 })).toThrow(/iterations/);
        expect(() => new GasVolume({ volume, relaxation: 2 })).toThrow(/relaxation/);
        expect(() => new GasVolume({ volume, up: [0, 0, 0] })).toThrow(/up/);
        expect(() => new GasVolume({ volume, cooling: -1 })).toThrow(/cooling/);
    });

    it('os programas do passo compõem, com a tabela de blocos comum nas instâncias do gás', () => {
        for (const module of [gasMark, gasLinks, gasAdvect, gasPressure, gasContent, gasFog])
            expect(() => composeWgsl(module)).not.toThrow();
        const mark = composeWgsl(gasMark).spec.source;
        // A fatia do passo na escrita (a inserção comum) e a anterior na leitura: duas instâncias do mesmo código.
        expect(mark).toContain('fn brick_insert_gas_live(');
        expect(mark).toContain('fn brick_at_gas_prev(');
        expect(mark).not.toContain('fn brick_insert_field(');
        const advect = composeWgsl(gasAdvect).spec.source;
        expect(advect).toContain('fn brick_find_gas(');
        expect(advect).toContain('fn brick_find_gas_prev(');
    });

    it('o depósito aceita o gás de destino e o campo de gás lê a caixa dele', () => {
        const gas = new GasVolume({ volume: fog(), voxel: 0.0625 });
        const system = new ParticleSystem({ capacity: 8, attributes: ['temperature'] });
        const deposit = new ParticleDeposit({
            from: system,
            to: gas,
            fields: ['density', 'temperature'],
        });
        expect(deposit.to).toBe(gas);
        expect(deposit.temperature).toBe(true);
        const field = new GasField({ gas });
        // O padrão da grade do campo: os nós da grade do volume de névoa.
        expect(field.size).toEqual([9, 13, 9]);
        expect(field.nodes).toBe(9 * 13 * 9);
        expect(new GasField({ gas, size: [5, 5, 5] }).nodes).toBe(125);
        expect(() => new GasField({ gas, size: [1, 5, 5] })).toThrow(/2 nós/);
        expect(() => new GasField({ gas, drag: -1 })).toThrow(/drag/);
    });
});
