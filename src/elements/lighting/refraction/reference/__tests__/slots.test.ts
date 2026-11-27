import { describe, expect, it } from 'vitest';
import { splitLobes, takeSlots, usesRoulette, type SlotCounter } from '../slots';

// A regra de vagas da cadeia da refração (spec 042, T038): qualquer vaga divide, sem vaga o lobo menor é truncado,
// nenhum lobo delta por sorteio.

const counter = (total: number, taken = 1): SlotCounter => ({ total, taken });

describe('regra de vagas — a tomada de vaga', () => {
    it('as vagas saem em ordem, cada uma uma vez, até o total', () => {
        const c = counter(5, 1);
        expect([takeSlots(c, 1), takeSlots(c, 1), takeSlots(c, 1), takeSlots(c, 1)]).toEqual([
            1, 2, 3, 4,
        ]);
        expect(takeSlots(c, 1)).toBe(-1);
        expect(c.taken).toBe(5);
    });

    it('tudo ou nada: os dois canais da dispersão se abrem juntos ou o contador fica como estava', () => {
        const c = counter(5, 3);
        expect(takeSlots(c, 2)).toBe(3);
        expect(c.taken).toBe(5);
        const full = counter(5, 4);
        expect(takeSlots(full, 2)).toBe(-1);
        expect(full.taken).toBe(4);
        // A que sobrou ainda serve a um lobo só.
        expect(takeSlots(full, 1)).toBe(4);
    });
});

describe('regra de vagas — os lobos de uma interface lisa', () => {
    it('com vaga, os dois lobos seguem: o de mais energia na vaga do caminho, o outro numa vaga tomada', () => {
        const c = counter(5, 1);
        const { fates, truncated } = splitLobes([{ energy: 0.04 }, { energy: 0.96 }], c);
        expect(fates).toEqual([{ slot: 1 }, { slot: 'own' }]);
        expect(truncated).toBe(0);
        expect(c.taken).toBe(2);
    });

    it('qualquer vaga divide: o caminho que já é um ramo também abre os dois lobos', () => {
        // O pixel já tem três caminhos vivos (o principal e dois ramos); o terceiro chega a uma interface.
        const c = counter(5, 3);
        const { fates } = splitLobes([{ energy: 0.3 }, { energy: 0.7 }], c);
        expect(fates).toEqual([{ slot: 3 }, { slot: 'own' }]);
        expect(c.taken).toBe(4);
    });

    it('sem vaga, segue o lobo de mais energia e o outro é truncado, com a energia dele medida', () => {
        const c = counter(5, 5);
        const { fates, truncated } = splitLobes([{ energy: 0.2 }, { energy: 0.8 }], c);
        expect(fates).toEqual([{ slot: 'truncated' }, { slot: 'own' }]);
        expect(truncated).toBeCloseTo(0.2, 12);
        expect(c.taken).toBe(5);
    });

    it('vagas para alguns: seguem os de mais energia, do mais forte para o mais fraco', () => {
        // A reflexão e a transmissão de três canais (a dispersão aberta): quatro lobos, uma vaga livre.
        const c = counter(5, 4);
        const { fates, truncated } = splitLobes(
            [{ energy: 0.05 }, { energy: 0.3 }, { energy: 0.4 }, { energy: 0.25 }],
            c,
        );
        expect(fates).toEqual([
            { slot: 'truncated' },
            { slot: 4 },
            { slot: 'own' },
            { slot: 'truncated' },
        ]);
        expect(truncated).toBeCloseTo(0.3, 12);
    });

    it('o lobo sem energia não toma vaga (a reflexão total: só a reflexão segue)', () => {
        const c = counter(5, 2);
        const { fates, truncated } = splitLobes([{ energy: 1 }, { energy: 0 }], c);
        expect(fates).toEqual([{ slot: 'own' }, { slot: 'truncated' }]);
        expect(truncated).toBe(0);
        expect(c.taken).toBe(2);
    });

    it('nenhum sorteio: o mesmo estado dá sempre os mesmos destinos', () => {
        const run = (): unknown =>
            splitLobes([{ energy: 0.5 }, { energy: 0.5 }], counter(5, 1)).fates;
        expect(run()).toEqual(run());
        // No empate, o primeiro lobo fica com a vaga do caminho.
        expect(run()).toEqual([{ slot: 'own' }, { slot: 1 }]);
    });
});

describe('regra de vagas — quando há sorteio', () => {
    it('só nos lobos contínuos: a microfaceta áspera e a transmissão parcial', () => {
        const SMOOTH = 0.01;
        expect(usesRoulette(0, SMOOTH, 1)).toBe(false);
        expect(usesRoulette(SMOOTH, SMOOTH, 1)).toBe(false);
        expect(usesRoulette(0.09, SMOOTH, 1)).toBe(true);
        expect(usesRoulette(0, SMOOTH, 0.5)).toBe(true);
        // A interface lisa de um material todo transmissivo ou todo opaco nunca sorteia.
        expect(usesRoulette(0, SMOOTH, 0)).toBe(false);
    });
});
