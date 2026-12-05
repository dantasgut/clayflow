import { describe, expect, it } from 'vitest';
import { ToneMapping } from '../ToneMapping';

// A apresentação (spec 011) e a exposição automática (spec 042, T056): os padrões e a validação.

describe('ToneMapping', () => {
    it('padrões: AgX, 0 EV, sem a automática, compensação 0 e a faixa [-20, 20]', () => {
        const t = new ToneMapping();
        expect(t.data.operator).toBe('agx');
        expect(t.data.exposure).toBe(0);
        expect(t.data.auto).toBe(false);
        expect(t.data.compensation).toBe(0);
        expect(t.data.range).toEqual([-20, 20]);
    });

    it('a automática com a compensação e a faixa pedidas', () => {
        const t = new ToneMapping({ auto: true, compensation: 1.5, range: [-12, 4] });
        expect(t.data.auto).toBe(true);
        expect(t.data.compensation).toBe(1.5);
        expect(t.data.range).toEqual([-12, 4]);
    });

    it('a faixa é copiada: mudar a pedida depois não muda a da apresentação', () => {
        const range: [number, number] = [-3, 3];
        const t = new ToneMapping({ range });
        range[0] = -9;
        expect(t.data.range).toEqual([-3, 3]);
    });

    it('recusa compensação não finita e faixa invertida ou não finita', () => {
        expect(() => new ToneMapping({ compensation: Number.NaN })).toThrow(/compensação/);
        expect(() => new ToneMapping({ range: [2, -2] })).toThrow(/faixa/);
        expect(() => new ToneMapping({ range: [0, Number.POSITIVE_INFINITY] })).toThrow(/faixa/);
    });
});
