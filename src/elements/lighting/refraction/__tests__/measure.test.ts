/**
 * As medidas do traçado da refração (spec 042): o kernel `refraction_measure.wgsl` só guarda a janela na série e
 * entrega as maiores dela; dimensionar os blocos, as rodadas, as vagas e as páginas é do estágio (`RefractionFlow`).
 */
import { describe, expect, it } from 'vitest';
import { refractionMeasure } from '../shaders';
import {
    REFRACTION_MEASURE_WINDOW,
    REFRACTION_MEASURE_WORDS,
    RefractionDecisionSchema,
} from '../schemas';

describe('refraction_measure — a janela das medidas na série (spec 042)', () => {
    it('o kernel: a janela na série, o teto de rodadas com caminho vivo e o eco da tela — sem regra de tamanho', () => {
        const source = refractionMeasure.source ?? '';
        expect(REFRACTION_MEASURE_WORDS).toBe(4 + 2 * REFRACTION_MEASURE_WINDOW);
        expect(source).toContain('for (var k = 0u; k < REFRACTION_MEASURE_WINDOW; k++) {');
        expect(source).toContain('let rounds_now = select(alive, NONE, alive >= p.rounds.y);');
        // Com os representantes de folha de água ampla do quadro (spec 050: fora da fila).
        expect(source).toContain(
            'refraction_decision[0] = RefractionDecision(queue_max, rounds_max, p.sizes.x, p.rounds.x,\n        refraction_queue_count_read[11]);',
        );
        // A fatia anterior só entra se a série a diz contínua.
        expect(source).toContain(
            'let filled = select(0u, min(refraction_measure_previous[1], REFRACTION_MEASURE_WINDOW), continuous);',
        );
        // As regras de tamanho (os blocos, as rodadas, os pixels de um bloco, as páginas) não estão no kernel.
        expect(source).not.toContain('countLeadingZeros');
        expect(source).not.toContain('let chunks');
        expect(source).not.toContain('let pages');
    });

    it('o registro lido de volta: a maior fila, as maiores rodadas e a tela e o teto para que foram medidas', () => {
        expect([...RefractionDecisionSchema.fields.keys()]).toEqual([
            'queue',
            'rounds',
            'blocks',
            'full',
            'sheets',
        ]);
    });
});
