/**
 * As medidas do traçado da refração na GPU (spec 042): as contas inteiras do kernel `refraction_measure.wgsl` — os
 * blocos, as rodadas, os pixels de um bloco e as páginas dos fins de caminho — contra as fórmulas que a CPU usava
 * (`RefractionFlow`, antes da spec 042), numa faixa de contagens.
 */
import { describe, expect, it } from 'vitest';
import { refractionMeasure } from '../shaders';
import { REFRACTION_MEASURE_WINDOW, REFRACTION_MEASURE_WORDS } from '../schemas';

/** O espelho das contas do kernel (u32). */
function kernel(queue: number, p: { blocks: number; chain: number; tiles: number; step: number }) {
    const grown = Math.floor((5 * queue + 3) / 4);
    const all = Math.floor((p.blocks + p.chain - 1) / p.chain);
    const chunks = Math.max(1, Math.min(all, Math.floor((grown + p.chain - 1) / p.chain)));
    const wanted = Math.max(grown, 1);
    const power = wanted > 1 ? 2 ** (32 - Math.clz32(wanted - 1)) : 1;
    const pixels = Math.max(1, Math.min(p.blocks, power));
    const pagesWanted = Math.floor((5 * queue + 32 * p.step - 1) / (32 * p.step)) * p.step;
    const pages = Math.min(p.tiles, Math.max(p.step, pagesWanted));
    return { chunks, pixels, pages };
}

/** As fórmulas que a CPU usava (f64). */
function reference(
    queue: number,
    p: { blocks: number; chain: number; tiles: number; step: number },
) {
    const all = Math.ceil(p.blocks / p.chain);
    const chunks = Math.max(1, Math.min(all, Math.ceil((1.25 * queue) / p.chain)));
    const wanted = 2 ** Math.ceil(Math.log2(Math.max(1, Math.ceil(1.25 * queue))));
    const pixels = Math.max(1, Math.min(p.blocks, wanted));
    const pagesWanted = Math.ceil((2 * 1.25 * queue) / 16 / p.step) * p.step;
    const pages = Math.min(p.tiles, Math.max(p.step, pagesWanted));
    return { chunks, pixels, pages };
}

describe('refraction_measure — as decisões na GPU (spec 042)', () => {
    it('os blocos, os pixels de um bloco e as páginas iguais às fórmulas da CPU, de 0 a 2 milhões de pixels na fila', () => {
        // Arrange
        const p = { blocks: 518_400, chain: 65_536, tiles: 32_400, step: 256 };
        const queues = [0, 1, 2, 3, 4, 5, 255, 256, 1023, 1024, 1025, 52_428, 52_429, 65_536];
        for (let q = 70_000; q <= 2_000_000; q += 37_511) queues.push(q);

        // Act + Assert
        for (const queue of queues) expect(kernel(queue, p)).toEqual(reference(queue, p));
    });

    it('o kernel: a janela na série, a folga de um quarto, o teto de rodadas com caminho vivo e o eco da tela', () => {
        const source = refractionMeasure.source ?? '';
        expect(REFRACTION_MEASURE_WORDS).toBe(4 + 2 * REFRACTION_MEASURE_WINDOW);
        expect(source).toContain('for (var k = 0u; k < REFRACTION_MEASURE_WINDOW; k++) {');
        expect(source).toContain('let grown = (5u * queue_max + 3u) / 4u;');
        expect(source).toContain('let rounds_now = select(alive, NONE, alive >= p.rounds.y);');
        expect(source).toContain(
            'let rounds = select(min(full, rounds_max + 1u + margin), full, open);',
        );
        expect(source).toContain(
            'refraction_decision[0] = RefractionDecision(chunks, rounds, pixels, pages, blocks, full, 0u, 0u);',
        );
        // A fatia anterior só entra se a série a diz contínua.
        expect(source).toContain(
            'let filled = select(0u, min(refraction_measure_previous[1], REFRACTION_MEASURE_WINDOW), continuous);',
        );
    });
});
