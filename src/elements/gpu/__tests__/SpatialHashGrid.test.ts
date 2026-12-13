/**
 * Grade de pontos (`SpatialHashGrid`; spec 007 e spec 046, R5): por espalhamento — tamanho da tabela, preparação em
 * duas fases (buffers e kernels recriados só quando mudam, parâmetros escritos), sequência gravada e o hash/célula de
 * referência que o WGSL usa — e por tabela periódica com a lista de vizinhos (a busca de vizinhança dos fluidos).
 */
import { describe, expect, it, vi } from 'vitest';
import {
    GRID_NEIGHBOR_CANDIDATES,
    GRID_OVERFLOW_CHECK_FRAMES,
    GRID_SORT_MAX,
    SpatialHashGrid,
    hashTableSize,
} from '../compute/SpatialHashGrid';
import gridSortSource from '../compute/wgsl/grid_sort.wgsl?raw';
import gridNeighborsSource from '../compute/wgsl/grid_neighbors.wgsl?raw';
import { HashGridParamsSchema } from '../compute/schemas';
import { specName, workHarness } from './helpers/workHarness';
import { recordingFrame } from '../../physics/__tests__/helpers/recordingFrame';
import type { StorageBufferSpec } from '../../../scene/contracts/gpu';

const items: StorageBufferSpec = {
    kind: 'buffer',
    subkind: 'storage',
    discriminator: 'proxies',
    byteSize: 1 << 16,
};
function setup() {
    const h = workHarness();
    const grid = new SpatialHashGrid(h.ctx, { discriminator: 'g' });
    return { ...h, grid };
}

/** Referência na CPU de `sh_cell`/`sh_hash` (spatial_hash.wgsl). */
function hashOf(p: readonly [number, number, number], cellSize: number, mask: number): number {
    const c = p.map((v) => Math.floor(v / cellSize) | 0);
    const h =
        (Math.imul(c[0]! >>> 0, 73856093) >>> 0)
        ^ (Math.imul(c[1]! >>> 0, 19349663) >>> 0)
        ^ (Math.imul(c[2]! >>> 0, 83492791) >>> 0);
    return (h >>> 0) & mask;
}

describe('SpatialHashGrid (spec 007)', () => {
    it('tabela: potência de 2, pelo menos 1024 e ≥ 2 × itens', () => {
        expect(hashTableSize(0)).toBe(1024);
        expect(hashTableSize(512)).toBe(1024);
        expect(hashTableSize(513)).toBe(2048);
        expect(hashTableSize(10_000)).toBe(32_768);
    });

    it('prepare declara tabela e itens no trabalho, envia os parâmetros e só realoca o que muda', () => {
        const s = setup();
        expect(s.grid.prepare(items, 100, 0.5)).toBe(true);
        expect(s.grid.cellStart.byteSize).toBe(1024 * 4);
        expect(s.grid.cellItems.byteSize).toBe(100 * 4);
        const firstStart = s.grid.cellStart;
        const firstItems = s.grid.cellItems;
        s.frame(); // os parâmetros vão no envio dos sujos
        const bytes = s.bytesOf(s.grid.params);
        const u32 = new Uint32Array(bytes.buffer, bytes.byteOffset, 4);
        const f32 = new Float32Array(bytes.buffer, bytes.byteOffset, 4);
        expect(u32[HashGridParamsSchema.offsetOf('count') / 4]).toBe(100);
        expect(u32[HashGridParamsSchema.offsetOf('table_mask') / 4]).toBe(1023);
        expect(f32[HashGridParamsSchema.offsetOf('cell_size') / 4]).toBe(0.5);
        expect(s.grid.prepare(items, 200, 0.5)).toBe(true); // capacidade dos itens cresce (200 > 100)
        expect(s.grid.cellItems).not.toBe(firstItems);
        expect(s.core.destroy).toHaveBeenCalledWith(firstItems);
        expect(s.grid.cellStart).toBe(firstStart); // a tabela não mudou: a C2 mantém o buffer
        expect(s.grid.prepare(items, 150, 0.7)).toBe(false);
        expect(s.grid.prepare(items, 600, 0.7)).toBe(true); // tabela 2048
        expect(s.grid.cellStart.byteSize).toBe(2048 * 4);
        expect(s.core.destroy).toHaveBeenCalledWith(firstStart);
    });

    it('record grava: zera contagens, conta, soma prefixos, copia cursores e espalha; sem itens, nada', () => {
        const s = setup();
        s.grid.prepare(items, 0, 1);
        const empty = recordingFrame();
        s.grid.record(empty.frame);
        expect(empty.sequence).toEqual([]);
        s.grid.prepare(items, 50, 1);
        const rec = recordingFrame();
        s.grid.record(rec.frame);
        expect(rec.sequence[0]).toMatch(/^clear:g:counts:/);
        expect(rec.sequence[1]).toBe('pass:SpatialHashGrid.count');
        expect(rec.sequence).toContain('pass:PrefixSum.scan_top');
        expect(rec.sequence.at(-1)).toBe('pass:SpatialHashGrid.scatter');
        expect(rec.copies).toBe(2); // counts → starts (scan fora do lugar) e starts → cursores
    });

    it('referência do hash: células vizinhas caem em baldes da tabela e coordenadas negativas são válidas', () => {
        const mask = 1023;
        const a = hashOf([0.1, 0.1, 0.1], 1, mask);
        const b = hashOf([-0.1, 0.1, 0.1], 1, mask);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(mask);
        expect(b).toBeLessThanOrEqual(mask);
        expect(a).not.toBe(b);
        expect(hashOf([0.9, 0.2, 0.3], 1, mask)).toBe(a); // mesma célula
    });

    it('destroy solta tabela, itens e níveis da soma (a C2 os libera)', () => {
        const s = setup();
        s.grid.prepare(items, 10, 1);
        const own = [s.grid.cellCount, s.grid.cellStart, s.grid.cellItems];
        const level = s.resources.bufferOf(s.work, 'g:scan:scan_level:1');
        s.grid.destroy();
        for (const spec of [...own, level]) expect(s.core.destroy).toHaveBeenCalledWith(spec);
        expect(s.resources.bufferOf(s.work, 'g:counts')).toBeUndefined();
        expect(() => s.grid.cellStart).toThrow(/prepare/);
    });
});

const particles: StorageBufferSpec = {
    kind: 'buffer',
    subkind: 'storage',
    discriminator: 'particles',
    byteSize: 1024 * 64,
};
const live: StorageBufferSpec = {
    kind: 'buffer',
    subkind: 'storage',
    discriminator: 'particles:live',
    byteSize: 128,
};

function tableSetup(gridDim: [number, number, number]) {
    const h = workHarness();
    const grid = new SpatialHashGrid(h.ctx, {
        discriminator: 'ns:test',
        label: 'NS',
        table: {
            maxParticles: 1024,
            particleStrideF32: 16,
            gridDim,
            cellSize: 0.1,
            origin: [-1.6, -1.6, -1.6],
        },
        neighbors: { max: 16 },
    });
    /** Nome do buffer que a C2 alocou para o descritor `name` da grade. */
    const own = (name: string): string => specName(h.resources.bufferOf(h.work, `ns:test:${name}`));
    return { ...h, grid, own };
}

describe('SpatialHashGrid por tabela periódica, com a lista de vizinhos (spec 046, R5)', () => {
    const table = {
        maxParticles: 8,
        particleStrideF32: 16,
        gridDim: [4, 4, 4],
        cellSize: 1,
        origin: [0, 0, 0],
    } as const;

    it('neighbors.max fora de [1, 128] → RangeError; a lista de vizinhos requer a tabela', () => {
        const { ctx } = workHarness();
        expect(
            () => new SpatialHashGrid(ctx, { discriminator: 'x', table, neighbors: { max: 0 } }),
        ).toThrow(RangeError);
        expect(
            () => new SpatialHashGrid(ctx, { discriminator: 'y', table, neighbors: { max: 129 } }),
        ).toThrow(RangeError);
        expect(
            () => new SpatialHashGrid(ctx, { discriminator: 'z', neighbors: { max: 16 } }),
        ).toThrow(/table/);
    });

    it('a função da célula certa em cada chamada: prepare é do espalhamento, prepareParticles da tabela', () => {
        const s = tableSetup([16, 16, 16]);
        expect(() => s.grid.prepare(particles, 10, 1)).toThrow(/prepareParticles/);
        const h = setup();
        expect(() => {
            h.grid.prepareParticles(particles, live);
        }).toThrow(/prepare/);
        expect(() => h.grid.tableView).toThrow(/tabela/);
    });

    it('sequência: contagem, soma de prefixos das células, espalhamento, ordenação, posições e busca num passe', () => {
        const { grid } = tableSetup([64, 64, 64]);
        const rec = recordingFrame();
        grid.prepareParticles(particles, live);
        grid.record(rec.frame, 100);
        expect(rec.passes.map((p) => [p.label, p.dispatches[0]])).toEqual([
            // As 64³ células da grade e a extra das partículas fora dela.
            ['NS.count', [100, 64]],
            ['NS.scan.scan_local', [262_145, 256]],
            ['NS.scan.scan_local', [1025, 256]],
            ['NS.scan.scan_top', [1]],
            ['NS.scan.scan_combine', [1025, 256]],
            ['NS.scan.scan_combine', [262_145, 256]],
            ['NS.scatter', [100, 64]],
            ['NS.sort', [262_145, 64]],
            ['NS.gather', [100, 64]],
            ['NS.neighbors', [100, 64]],
        ]);
        // contagens → inícios (a soma roda no lugar nos inícios) e inícios → cursores.
        expect(rec.copies).toBe(2);
    });

    it('zera contagens no fluxo de comandos a cada reconstrução', () => {
        const { grid, own } = tableSetup([16, 16, 16]);
        const rec = recordingFrame();
        grid.prepareParticles(particles, live, 2);
        grid.record(rec.frame, 10);
        grid.record(rec.frame, 10);
        const once = ['counts', 'ncount', 'order'].map((n) => `clear:${own(n)}@0`);
        expect(rec.sequence.filter((s) => s.startsWith('clear:'))).toEqual([...once, ...once]);
    });

    it('contagem 0 não grava nada; gravar sem prepareParticles → erro; a gravação não cria objetos de GPU', () => {
        const { grid, core } = tableSetup([16, 16, 16]);
        const empty = recordingFrame();
        grid.record(empty.frame, 0);
        expect(empty.passes).toHaveLength(0);
        expect(() => {
            grid.record(recordingFrame().frame, 10);
        }).toThrow(/prepareParticles/);
        grid.prepareParticles(particles, live, 3);
        const created = vi.mocked(core.create).mock.calls.length;
        const rec = recordingFrame();
        for (let i = 0; i < 3; i++) grid.record(rec.frame, 10);
        expect(vi.mocked(core.create).mock.calls.length).toBe(created);
    });

    it('prepareParticles com outro buffer de partículas refaz os kernels; com o mesmo, nada', () => {
        const { grid, core } = tableSetup([16, 16, 16]);
        grid.prepareParticles(particles, live);
        const before = vi.mocked(core.destroy).mock.calls.length;
        grid.prepareParticles(particles, live);
        expect(vi.mocked(core.destroy).mock.calls.length).toBe(before);
        grid.prepareParticles({ ...particles, discriminator: 'particles2' }, live);
        const destroyed = vi.mocked(core.destroy).mock.calls.map((c) => specName(c[0]));
        expect(destroyed.filter((d) => d.endsWith('_pipeline')).sort()).toEqual([
            'ns:test:count_pipeline',
            'ns:test:gather_pipeline',
            'ns:test:neighbors_pipeline',
            'ns:test:scatter_pipeline',
            'ns:test:sort_pipeline',
        ]);
    });

    it('a tabela dobra o domínio em 80 células por eixo; a vista dá a grade para quem consulta um ponto', () => {
        const { grid } = tableSetup([200, 40, 200]);
        const view = grid.tableView;
        expect(view.gridDim).toEqual([200, 40, 200]);
        expect(view.tableDim).toEqual([80, 40, 80]);
        expect(view.cellStart.byteSize).toBeGreaterThanOrEqual((80 * 40 * 80 + 1) * 4);
        expect(view.sortedParticles).toBe(grid.cellItems);
        expect(grid.particleCapacity).toBe(1024);
        expect(grid.neighborList.byteSize).toBe(1024 * 16 * 4);
    });

    it('os buffers da grade e os da soma de prefixos são do trabalho: dispose os solta e a C2 os libera', () => {
        const { grid, core, own, world, work } = tableSetup([64, 64, 64]);
        grid.prepareParticles(particles, live);
        grid.record(recordingFrame().frame, 100);
        const cellStart = own('starts');
        const nlist = own('nlist');
        grid.dispose();
        world.remove(work);
        const destroyed = vi.mocked(core.destroy).mock.calls.map((c) => specName(c[0]));
        expect(destroyed.filter((d) => d.startsWith('ns:test:scan:scan_level:'))).toHaveLength(2);
        expect(destroyed).toContain(cellStart);
        expect(destroyed).toContain(nlist);
    });
});

describe('SpatialHashGrid — o contador de estouro dos tetos (spec 046, R15)', () => {
    it('os tetos do TypeScript são os do WGSL', () => {
        expect(gridSortSource).toContain(`const GRID_SORT_MAX: u32 = ${GRID_SORT_MAX}u;`);
        expect(gridNeighborsSource).toContain(
            `const GRID_NEIGHBOR_CANDIDATES: u32 = ${GRID_NEIGHBOR_CANDIDATES}u;`,
        );
    });

    it('a grade ordenada lê o contador pela espera e avisa uma vez; a sem ordenação não espera nem lê', () => {
        const h = workHarness();
        const sorted = new SpatialHashGrid(h.ctx, { discriminator: 's', sort: true });
        const plain = new SpatialHashGrid(h.ctx, { discriminator: 'p' });
        const c = { timer: vi.fn(), read: vi.fn() };
        plain.watchOverflow(c);
        plain.readOverflow(c);
        expect(c.timer).not.toHaveBeenCalled();
        sorted.watchOverflow(c);
        expect(c.timer).toHaveBeenLastCalledWith(GRID_OVERFLOW_CHECK_FRAMES);
        // Sem a grade dimensionada: a espera seguinte, sem leitura.
        sorted.readOverflow(c);
        expect(c.read).not.toHaveBeenCalled();
        expect(c.timer).toHaveBeenCalledTimes(2);
        sorted.prepare(items, 100, 0.5);
        sorted.readOverflow(c);
        expect(c.read).toHaveBeenCalledWith(h.ctx.work, 's:overflow');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const delivered = (record: Record<string, unknown>) =>
            ({
                type: 'readDelivered',
                resource: h.ctx.work,
                descId: 's:overflow',
                record,
                tag: undefined,
            }) as const;
        expect(sorted.overflowDelivered(delivered({ sort_peak: 0, neighbor_cut: 0 }), c)).toBe(
            true,
        );
        expect(warn).not.toHaveBeenCalled();
        expect(
            sorted.overflowDelivered({ ...delivered({ sort_peak: 2000 }), descId: 'x' }, c),
        ).toBe(false);
        sorted.overflowDelivered(delivered({ sort_peak: 2000, neighbor_cut: 1 }), c);
        sorted.overflowDelivered(delivered({ sort_peak: 3000, neighbor_cut: 1 }), c);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]![0])).toMatch(/2000 itens.*1024.*4096 candidatos/);
        warn.mockRestore();
    });
});
