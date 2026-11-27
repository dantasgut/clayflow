import { describe, expect, it } from 'vitest';
import { DIFFUSE_SOLID_ANGLE, directWeights, lobeSolidAngle } from '../lightDirect';

// Os pesos da luz direta num nó (spec 042, T037): somam 1; o lobo estreito pesa o ramo, o largo pesa a fonte.

describe('luz direta num nó — os pesos entre amostrar a fonte e o ramo que a atinge', () => {
    it('somam 1 para qualquer par de ângulos sólidos', () => {
        for (const source of [0, 1e-6, 6.8e-5, 0.01, 0.4, 2, 2 * Math.PI])
            for (const lobe of [0, 1e-7, 1e-3, 0.05, 1, Math.PI, 2 * Math.PI]) {
                const w = directWeights(source, lobe);
                expect(w.source + w.branch).toBeCloseTo(1, 12);
                expect(w.source).toBeGreaterThanOrEqual(0);
                expect(w.branch).toBeGreaterThanOrEqual(0);
            }
    });

    it('o lobo estreito diante de uma fonte maior pesa o ramo; o largo diante de uma fonte pequena pesa a fonte', () => {
        // Um painel de 0,1 sr: a faceta lisa (α = 0,01) quase toda do ramo; o difuso quase todo da amostragem.
        const panel = 0.1;
        const smooth = directWeights(panel, lobeSolidAngle(0.01, 0.01, 0.8));
        expect(smooth.branch).toBeGreaterThan(0.98);
        const diffuse = directWeights(panel, DIFFUSE_SOLID_ANGLE);
        expect(diffuse.source).toBeGreaterThan(0.96);
        // O mesmo lobo médio (α = 0,2): do ramo diante do painel grande, da fonte diante do disco do sol (6,8e-5 sr).
        const lobe = lobeSolidAngle(0.2, 0.2, 0.8);
        expect(directWeights(1.5, lobe).branch).toBeGreaterThan(0.75);
        expect(directWeights(6.8e-5, lobe).source).toBeGreaterThan(0.999);
    });

    it('o peso do ramo cresce com o tamanho da fonte e cai com a largura do lobo', () => {
        const lobe = lobeSolidAngle(0.1, 0.1, 1);
        let before = -1;
        for (const source of [1e-5, 1e-3, 0.05, 0.5, 3]) {
            const w = directWeights(source, lobe).branch;
            expect(w).toBeGreaterThan(before);
            before = w;
        }
        before = 2;
        for (const alpha of [0.005, 0.02, 0.1, 0.4, 1]) {
            const w = directWeights(0.05, lobeSolidAngle(alpha, alpha, 1)).branch;
            expect(w).toBeLessThan(before);
            before = w;
        }
    });

    it('os limites: o lobo delta é todo do ramo; a fonte sem tamanho é toda da amostragem', () => {
        expect(directWeights(0.05, 0)).toEqual({ source: 0, branch: 1 });
        expect(directWeights(0, 0.3)).toEqual({ source: 1, branch: 0 });
        // Nenhum dos dois tem tamanho (um ponto de luz num espelho): não há imagem; o peso fica com a amostragem.
        expect(directWeights(0, 0)).toEqual({ source: 1, branch: 0 });
        // Valores negativos ou não finitos de entrada não dão peso fora de [0, 1].
        expect(directWeights(-1, 0.2)).toEqual({ source: 1, branch: 0 });
    });

    it('o ângulo sólido do lobo: 4π · αx · αy · n·v, até o hemisfério', () => {
        expect(lobeSolidAngle(0.1, 0.1, 1)).toBeCloseTo(4 * Math.PI * 0.01, 12);
        // Anisotrópico: o produto dos dois α.
        expect(lobeSolidAngle(0.4, 0.05, 0.5)).toBeCloseTo(4 * Math.PI * 0.4 * 0.05 * 0.5, 12);
        // O lobo muito áspero não passa do hemisfério; o delta não tem ângulo.
        expect(lobeSolidAngle(1, 1, 1)).toBe(2 * Math.PI);
        expect(lobeSolidAngle(0, 0, 1)).toBe(0);
        // Visto rasante, o lobo refletido se estreita.
        expect(lobeSolidAngle(0.2, 0.2, 0.1)).toBeLessThan(lobeSolidAngle(0.2, 0.2, 0.9));
    });
});
