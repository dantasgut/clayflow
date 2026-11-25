import { describe, expect, it } from 'vitest';
import {
    sourceHit,
    sourceSample,
    sourceSolidAngle,
    type SourceShape,
} from '../reference/lightSource';

const base = {
    center: [0, 2, 0],
    normal: [0, -1, 0],
    axis: [1, 0, 0],
} as const;
const rect: SourceShape = { ...base, shape: 'rect', a: 0.5, b: 0.25 };
const disc: SourceShape = { ...base, shape: 'disc', a: 0.4, b: 0 };
const sphere: SourceShape = { ...base, shape: 'sphere', a: 0.3, b: 0 };

/** A média de `f` sobre uma grade de `n × n` amostras estratificadas pelo centro. */
function average(n: number, f: (u: readonly [number, number]) => number): number {
    let sum = 0;
    for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) sum += f([(i + 0.5) / n, (j + 0.5) / n]);
    return sum / (n * n);
}

describe('a referência da fonte de uma luz (spec 042)', () => {
    it('a soma dos pesos das amostras é o ângulo sólido da fonte, nas três formas', () => {
        // Arrange
        const p = [0.3, 0, 0.2] as const;

        for (const s of [rect, disc, sphere]) {
            // Act
            const sampled = average(256, (u) => sourceSample(s, p, u).weight);
            const exact = sourceSolidAngle(s, p);

            // Assert
            expect(sampled).toBeCloseTo(exact, 4);
        }
    });

    it('o ângulo sólido do disco visto do eixo é o do cone', () => {
        // Arrange
        const h = 2;
        const expected = 2 * Math.PI * (1 - h / Math.hypot(h, disc.a));

        // Act
        const got = sourceSolidAngle(disc, [0, 0, 0]);

        // Assert
        expect(got).toBeCloseTo(expected, 6);
    });

    it('a esfera ocupa o cone de meio ângulo asin(raio / distância)', () => {
        // Arrange
        const d = 2;
        const expected = 2 * Math.PI * (1 - Math.sqrt(1 - (sphere.a * sphere.a) / (d * d)));

        // Act + Assert
        expect(sourceSolidAngle(sphere, [0, 0, 0])).toBeCloseTo(expected, 12);
    });

    it('atrás do lado que emite, o retângulo e o disco não têm ângulo sólido nem peso', () => {
        // Arrange
        const behind = [0, 3, 0] as const;

        // Act + Assert
        expect(sourceSolidAngle(rect, behind)).toBe(0);
        expect(sourceSolidAngle(disc, behind)).toBe(0);
        expect(sourceSample(rect, behind, [0.3, 0.7]).weight).toBe(0);
    });

    it('toda amostra aponta para um ponto da fonte: o raio nessa direção a atinge na distância dada', () => {
        // Arrange
        const p = [0.2, 0, -0.1] as const;

        for (const s of [rect, disc, sphere]) {
            for (const u of [
                [0.1, 0.2],
                [0.9, 0.5],
                [0.5, 0.95],
            ] as const) {
                // Act
                const sample = sourceSample(s, p, u);
                const t = sourceHit(s, p, sample.l, 100);

                // Assert
                expect(t).toBeDefined();
                expect(t!).toBeCloseTo(sample.dist, 6);
            }
        }
    });

    it('o raio que passa ao lado, que vem por trás ou que para antes não atinge a fonte', () => {
        // Arrange
        const up = [0, 1, 0] as const;

        // Act + Assert
        expect(sourceHit(rect, [0.6, 0, 0], up, 100)).toBeUndefined();
        expect(sourceHit(disc, [0.35, 0, 0.35], up, 100)).toBeUndefined();
        expect(sourceHit(rect, [0, 3, 0], [0, -1, 0], 100)).toBeUndefined();
        expect(sourceHit(sphere, [0, 0, 0], up, 1.5)).toBeUndefined();
        expect(sourceHit(sphere, [0, 0, 0], up, 100)).toBeCloseTo(1.7, 9);
    });

    it('a irradiância do retângulo num chão paralelo bate com a integral pelas amostras do disco equivalente em área, longe', () => {
        // Arrange: longe, a forma não importa — só a área e o cosseno.
        const far = [0, -40, 0] as const;
        const n = [0, 1, 0] as const;
        const irradiance = (s: SourceShape): number =>
            average(64, (u) => {
                const x = sourceSample(s, far, u);
                return x.weight * Math.max(0, x.l[0] * n[0] + x.l[1] * n[1] + x.l[2] * n[2]);
            });
        const sameArea: SourceShape = { ...disc, a: Math.sqrt((4 * rect.a * rect.b) / Math.PI) };

        // Act + Assert
        expect(Math.abs(irradiance(rect) / irradiance(sameArea) - 1)).toBeLessThan(1e-3);
    });
});
