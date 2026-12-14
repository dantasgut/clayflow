/** A referência do anel (spec 047, T007): as contas fechadas que ela tem de reproduzir. */
import { describe, expect, it } from 'vitest';
import { ringRate, ringRun } from '../ring';

describe('o anel das partículas (spec 047, T007)', () => {
    it('a taxa por passo em ponto fixo soma o inteiro exato no passo certo', () => {
        const r = ringRate(200 / 60);
        expect(r.whole).toBe(3);
        // 60 passos de 200/60 somam 200 exatos.
        const sum = 60 * r.whole + Number((60n * BigInt(r.fraction)) >> 32n);
        expect(sum).toBe(200);
    });

    it('sem encher, nada substituído nem perdido; a que nasce envelhece no mesmo passo', () => {
        // Vive 30 passos contando o do nascimento: no fim de cada passo, 29 vivas por partícula por passo.
        const s = ringRun(100, 'oldest', [{ ...ringRate(1), life: 30 }], 200);
        expect(s).toEqual({ head: 0, emitted: 200, replaced: 0, unborn: 0, alive: 29 });
    });

    it("'oldest' cheio: substitui a mais velha e conta; vivas = capacidade", () => {
        const s = ringRun(100, 'oldest', [{ ...ringRate(1), life: 180 }], 300);
        expect(s.alive).toBe(100);
        expect(s.replaced).toBe(200);
        expect(s.unborn).toBe(0);
        expect(s.emitted).toBe(300);
    });

    it("'wait' cheio: a nova não nasce e conta; nenhuma substituída", () => {
        const s = ringRun(100, 'wait', [{ ...ringRate(1), life: 180 }], 300);
        expect(s.replaced).toBe(0);
        // Os 100 primeiros nascem nos passos 0 a 99 e vivem até o passo 178 a 277; a cabeça avança mesmo sem nascer, então
        // nos passos 100 a 199 cada slot ainda está vivo (100 não nascem) e nos passos 200 a 299 já está livre.
        expect(s.unborn).toBe(100);
        expect(s.alive).toBe(100);
        expect(s.emitted).toBe(300);
    });

    it('duas fontes no mesmo anel avançam a cabeça uma depois da outra', () => {
        const s = ringRun(
            64,
            'oldest',
            [
                { ...ringRate(2), life: 10 },
                { ...ringRate(1), life: 10 },
            ],
            20,
        );
        expect(s.emitted).toBe(60);
        expect(s.head).toBe(60 % 64);
        // 3 por passo, cada uma viva em 9 fins de passo.
        expect(s.alive).toBe(27);
    });

    it('a taxa que enche o anel num passo cria a capacidade inteira e a cabeça fica', () => {
        const s = ringRun(16, 'oldest', [{ ...ringRate(40), life: 5 }], 3);
        expect(s.head).toBe(0);
        expect(s.emitted).toBe(48);
        expect(s.alive).toBe(16);
        expect(s.replaced).toBe(32);
    });
});
