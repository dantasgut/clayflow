import { describe, expect, it } from 'vitest';

import { sourceBurstRunStep, sourceBurstStep, sourceRebase } from '../sourceClock';

describe('o relógio da fonte: a rajada', () => {
    it('o passo da rajada é o passo em que o tempo simulado chega ao instante dela', () => {
        expect(sourceBurstStep(0, 1 / 60)).toBe(0);
        expect(sourceBurstStep(1 / 60, 1 / 60)).toBe(0);
        expect(sourceBurstStep(0.1, 1 / 60)).toBe(5);
    });

    it('a rajada cujo passo passou antes de a fonte rodar nasce no primeiro passo em que ela roda (C37)', () => {
        // A fonte ainda não rodou: o passo dela.
        expect(sourceBurstRunStep(0, undefined)).toBe(0);
        // Rodou depois do passo da rajada: o primeiro passo em que rodou.
        expect(sourceBurstRunStep(0, 7)).toBe(7);
        // Rodou antes: o passo da rajada.
        expect(sourceBurstRunStep(30, 7)).toBe(30);
        expect(sourceBurstRunStep(7, 7)).toBe(7);
    });

    it('a base seguinte conta a rajada adiada: o índice das partículas continua depois dela', () => {
        const first = sourceRebase(undefined, 7, 0, 100, undefined);
        const burst = { count: 40, step: sourceBurstRunStep(0, 7) };
        const next = sourceRebase(first, 20, 0, 100, burst);
        expect(next.emitted).toBe(40);
        // A base que não passou pela rajada não a conta.
        expect(sourceRebase(first, 7, 0, 100, burst).emitted).toBe(0);
    });
});
