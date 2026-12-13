import { describe, expect, it } from 'vitest';
import { bounceHeight, impactSpeed, riseHeight } from '../bounce';

describe('referência do quique (spec 045, T039)', () => {
    it('sem amortecimento: a chegada √(2gh) e a subida e²·h', () => {
        expect(impactSpeed(1)).toBeCloseTo(Math.sqrt(2 * 9.81), 12);
        expect(bounceHeight(1, 0.8)).toBeCloseTo(0.64, 12);
        expect(bounceHeight(2, 0.5)).toBeCloseTo(0.5, 12);
        expect(bounceHeight(1, 0)).toBe(0);
    });

    it('com amortecimento pequeno, tende ao sem amortecimento; com mais, quica menos', () => {
        expect(bounceHeight(1, 0.8, 1e-6)).toBeCloseTo(0.64, 5);
        const light = bounceHeight(1, 0.8, 0.05);
        const strong = bounceHeight(1, 0.8, 0.5);
        expect(light).toBeLessThan(0.64);
        expect(strong).toBeLessThan(light);
    });

    it('a queda e a subida com arrasto conferem com a integração passo a passo', () => {
        const c = 0.3;
        const g = 9.81;
        const dt = 1e-5;
        // Queda de 1 m do repouso.
        let y = 1;
        let v = 0;
        while (y > 0) {
            v += -g * dt;
            v *= Math.exp(-c * dt);
            y += v * dt;
        }
        expect(impactSpeed(1, c)).toBeCloseTo(-v, 3);
        // Subida a partir de 3 m/s.
        y = 0;
        v = 3;
        let top = 0;
        while (v > 0) {
            v += -g * dt;
            v *= Math.exp(-c * dt);
            y += v * dt;
            top = Math.max(top, y);
        }
        expect(riseHeight(3, c)).toBeCloseTo(top, 4);
    });
});
