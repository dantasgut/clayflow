import { describe, expect, it } from 'vitest';
import { standingDepth, waterNetwork, type ReliefGrid } from '../reference/hydrology';

// A referência da rede de água (spec 050, fase C): os lagos enchem até o transbordo, todo caminho desce até uma saída e
// a vazão é a chuva acumulada.

/**
 * Uma encosta que desce para x = 0 (o mar), com uma bacia fechada no meio, a borda dela levantada `sill` metros e um
 * entalhe meio metro mais baixo do lado do mar.
 */
function basin(sill: number): ReliefGrid {
    const [width, height] = [40, 30];
    const ground = new Float64Array(width * height);
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            let z = 2 + 0.5 * x;
            const r = Math.hypot(x - 22, y - 15);
            // A bacia: um buraco de 6 células de raio, com o fundo 4 m abaixo da encosta e a borda levantada.
            if (r < 6) z = 2 + 0.5 * 22 - 4 + 0.3 * r;
            else if (r < 8) z = Math.max(z, 2 + 0.5 * 22 + sill);
            ground[y * width + x] = z;
        }
    // Um entalhe na borda, do lado do mar: o único ponto mais baixo, por onde o lago sai.
    for (const x of [15, 16]) ground[15 * width + x] = 2 + 0.5 * 22 + sill - 0.5;
    return { width, height, cell: 10, ground };
}

describe('a rede de água de um relevo', () => {
    it('o lago enche até o ponto mais baixo da borda da bacia', () => {
        const grid = basin(1.5);
        const network = waterNetwork(grid, 0, 1e-7);
        const depth = standingDepth(grid, network);
        const center = 15 * grid.width + 22;
        // O transbordo: a célula mais baixa do anel da borda.
        let spill = Infinity;
        for (let y = 0; y < grid.height; y++)
            for (let x = 0; x < grid.width; x++) {
                const r = Math.hypot(x - 22, y - 15);
                if (r >= 6 && r < 8) spill = Math.min(spill, grid.ground[y * grid.width + x]!);
            }
        expect(network.level[center]).toBeCloseTo(spill, 12);
        expect(depth[center]).toBeGreaterThan(3);
        // Fora da bacia a água não fica parada.
        expect(depth[5 * grid.width + 5]).toBe(0);
    });

    it('todo caminho desce (ou anda no plano do lago) até uma saída', () => {
        const grid = basin(1.5);
        const network = waterNetwork(grid, 0, 1e-7);
        for (let i = 0; i < grid.ground.length; i++) {
            let at = i;
            let steps = 0;
            while (network.receiver[at]! >= 0) {
                const to = network.receiver[at]!;
                expect(network.level[to]!).toBeLessThanOrEqual(network.level[at]!);
                at = to;
                expect(++steps).toBeLessThan(grid.ground.length);
            }
        }
    });

    it('a vazão nas saídas é a chuva de todo o relevo', () => {
        const grid = basin(1.5);
        const rain = 2e-7;
        const network = waterNetwork(grid, 0, rain);
        let out = 0;
        for (let i = 0; i < grid.ground.length; i++)
            if (network.receiver[i] === -1) out += network.discharge[i]!;
        const total = rain * grid.cell * grid.cell * grid.ground.length;
        expect(Math.abs(out - total) / total).toBeLessThan(1e-12);
        // O rio que sai do lago leva a chuva da bacia inteira: mais que a de uma célula da encosta ao lado.
        const outlet = network.receiver.findIndex(
            (to, i) =>
                to >= 0
                && network.level[i]! > grid.ground[i]!
                && network.level[to] === grid.ground[to],
        );
        expect(outlet).toBeGreaterThanOrEqual(0);
        expect(network.discharge[network.receiver[outlet]!]!).toBeGreaterThan(100 * rain * 100);
    });

    it('o mar é o que está abaixo do nível dele', () => {
        const grid = basin(1.5);
        const network = waterNetwork(grid, 6, 0);
        // x < 8 fica abaixo de 6 m: é mar, no nível 6.
        expect(network.level[10 * grid.width + 3]).toBe(6);
        expect(network.receiver[10 * grid.width + 3]).toBe(-1);
        expect(network.level[10 * grid.width + 12]).toBe(grid.ground[10 * grid.width + 12]);
    });
});
