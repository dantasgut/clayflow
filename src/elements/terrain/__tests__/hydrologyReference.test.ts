import { describe, expect, it } from 'vitest';
import {
    accumulate,
    erodeRelief,
    fillLevels,
    FLOW_DIRECTIONS,
    receiverCell,
    standingDepth,
    steepestReceivers,
    waterNetwork,
    type ReliefGrid,
} from '../reference/hydrology';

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

describe('rede de água em passadas (as contas dos nós da GPU; spec 050, fase C)', () => {
    /** Um relevo de morros suaves com depressões, repetível. */
    function hills(n: number, cell: number): ReliefGrid {
        const ground = new Float64Array(n * n);
        for (let y = 0; y < n; y++)
            for (let x = 0; x < n; x++) {
                const [u, v] = [x / n, y / n];
                ground[y * n + x] =
                    40 * Math.sin(5.1 * u + 0.4) * Math.cos(4.3 * v - 0.7)
                    + 15 * Math.sin(13.7 * u * v + 1.1)
                    + 60 * (u + v)
                    + 6 * Math.sin(31 * u) * Math.sin(29 * v);
            }
        return { width: n, height: n, cell, ground };
    }

    it('o enchimento em passadas chega ao nível da fila de prioridade (mais a declividade mínima pelo caminho)', () => {
        const grid = hills(48, 30);
        const exact = waterNetwork(grid, 20, 1e-8);
        const { level, passes } = fillLevels(grid, grid.ground, 20, 1e-5);
        expect(passes).toBeLessThan(48 * 48);
        let worst = 0;
        for (let i = 0; i < level.length; i++) {
            expect(level[i]!).toBeGreaterThanOrEqual(exact.level[i]! - 1e-9);
            worst = Math.max(worst, level[i]! - exact.level[i]!);
        }
        // No máximo a declividade mínima vezes o caminho mais longo dentro de um lago.
        expect(worst).toBeLessThan(1e-5 * 30 * 48 * 2);
    });

    it('toda célula fora das saídas tem receptor mais baixo, e a vazão da rede é a chuva de todo o domínio', () => {
        const grid = hills(48, 30);
        const { level } = fillLevels(grid, grid.ground, 20, 1e-5);
        const receivers = steepestReceivers(grid, grid.ground, 20, level);
        const base = new Float64Array(level.length).fill(1e-8 * 30 * 30);
        const { flow } = accumulate(grid, receivers, base);
        let out = 0;
        for (let i = 0; i < level.length; i++) {
            const to = receiverCell(grid, i, receivers[i]!);
            if (to < 0) {
                out += flow[i]!;
                continue;
            }
            expect(level[to]!).toBeLessThan(level[i]!);
        }
        expect(out).toBeCloseTo(1e-8 * 30 * 30 * level.length, 12);
    });

    it('o relevo escavado: o nível da água só desce ao longo dos rios, e as encostas não passam do talude', () => {
        const grid = hills(48, 30);
        const law = { steepness: 0.002, concavity: 0.5, limit: 2 };
        const eroded = erodeRelief(grid, {
            seaLevel: 20,
            rain: 3e-8,
            minSlope: 1e-5,
            law,
            talus: 0.7,
        });
        let lower = 0;
        for (let i = 0; i < eroded.bed.length; i++) {
            expect(eroded.bed[i]!).toBeLessThanOrEqual(grid.ground[i]! + 1e-12);
            if (eroded.bed[i]! < grid.ground[i]! - 0.5) lower++;
            const to = receiverCell(grid, i, eroded.receiver[i]!);
            if (to >= 0) expect(eroded.level[to]!).toBeLessThan(eroded.level[i]!);
            const [x, y] = [i % grid.width, Math.floor(i / grid.width)];
            for (const [dx, dy] of FLOW_DIRECTIONS) {
                const [nx, ny] = [x + dx, y + dy];
                if (nx < 0 || ny < 0 || nx >= grid.width || ny >= grid.height) continue;
                const rise = eroded.bed[i]! - eroded.bed[ny * grid.width + nx]!;
                expect(rise).toBeLessThanOrEqual(0.7 * 30 * Math.hypot(dx, dy) + 1e-9);
            }
        }
        // A água escavou vales: uma parte do relevo ficou mais de meio metro abaixo.
        expect(lower).toBeGreaterThan(eroded.bed.length / 20);
    });
});
