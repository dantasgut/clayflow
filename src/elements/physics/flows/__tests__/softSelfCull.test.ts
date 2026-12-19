import { describe, expect, it } from 'vitest';
import { composeWgsl } from '../../../../scene/shaders/composeWgsl';
import { softSelfContact } from '../../shaders/positionStep';

// O descarte por distância do contato entre triângulos de corpos moles (spec 046, T075): o item da grade leva o raio do
// triângulo, e o par cujos centros ficam mais longe que os raios somados à espessura não é testado. O teste aresta
// contra aresta custava 6 ms por quadro com menos de 1 200 triângulos; com o descarte, a metade.

type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a: V, b: V, t: number): V => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
];

/** A menor distância entre os segmentos `p1q1` e `p2q2`, por amostragem fina (referência de força bruta). */
function segmentDistance(p1: V, q1: V, p2: V, q2: V): number {
    let best = Infinity;
    for (let i = 0; i <= 24; i++)
        for (let j = 0; j <= 24; j++) {
            const d = sub(mix(p1, q1, i / 24), mix(p2, q2, j / 24));
            best = Math.min(best, Math.sqrt(dot(d, d)));
        }
    return best;
}

function bound(t: readonly V[]): { center: V; radius: number } {
    const center: V = [0, 1, 2].map((k) => (t[0]![k]! + t[1]![k]! + t[2]![k]!) / 3) as V;
    const radius = Math.max(
        ...t.map((v) => {
            const d = sub(v, center);
            return Math.sqrt(dot(d, d));
        }),
    );
    return { center, radius };
}

describe('contato entre triângulos de corpos moles: o descarte por distância', () => {
    it('os dois programas descartam pelo raio do item antes de ler as partículas', () => {
        const source = composeWgsl(softSelfContact).spec.source;
        // O item leva o raio: a maior distância do centro a um vértice.
        expect(source).toMatch(/soft_face_items\[f\] = vec4f\(c, sqrt\(/);
        expect(source).toContain('let reach = item.w + thickness;');
        expect(source).toContain('let reach = item.w + other.w + thickness;');
        expect(
            source.match(/if \(dot\(away, away\) > reach \* reach\) \{ continue; \}/g),
        ).toHaveLength(2);
    });

    it('o descarte é conservador: par descartado nunca tem arestas mais perto que a espessura', () => {
        // Sorteio reprodutível (LCG) de pares de triângulos.
        let state = 12345;
        const random = (): number => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return state / 2 ** 32;
        };
        const triangle = (shift: number): V[] =>
            [0, 1, 2].map(
                () => [random() + shift, random() - 0.5, random() - 0.5].map((x) => x) as V,
            );
        const thickness = 0.1;
        let discarded = 0;
        for (let n = 0; n < 400; n++) {
            const a = triangle(0);
            const b = triangle(2.5 * random());
            const ba = bound(a);
            const bb = bound(b);
            const away = sub(bb.center, ba.center);
            if (Math.sqrt(dot(away, away)) <= ba.radius + bb.radius + thickness) continue;
            discarded++;
            for (let i = 0; i < 3; i++)
                for (let j = 0; j < 3; j++)
                    expect(
                        segmentDistance(a[i]!, a[(i + 1) % 3]!, b[j]!, b[(j + 1) % 3]!),
                    ).toBeGreaterThanOrEqual(thickness);
        }
        // O sorteio cobre os dois lados do critério.
        expect(discarded).toBeGreaterThan(50);
        expect(discarded).toBeLessThan(350);
    });
});
