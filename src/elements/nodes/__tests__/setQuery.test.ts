import { describe, expect, it } from 'vitest';
import { closestOnMesh, closestOnTriangle, raycastMesh } from '../reference/query';

// Referência das consultas de um grafo de geometria a outra malha (spec 049, T053): casos de resposta conhecida.

/** Um quadrado de lado 2 em y = 0, centrado na origem: dois triângulos. */
const vertices = new Float32Array(
    [
        [-1, 0, -1],
        [1, 0, -1],
        [1, 0, 1],
        [-1, 0, 1],
    ].flatMap(([x, y, z]) => [x!, y!, z!, 0, 1, 0, 0, 0]),
);
const triangles = [0, 2, 1, 0, 3, 2];

describe('referência das consultas a outra malha', () => {
    it('o ponto mais perto de um ponto acima do quadrado é o pé dele', () => {
        const r = closestOnMesh(vertices, triangles, [0.25, 3, -0.5]);
        expect(r.found).toBe(true);
        expect(r.distance).toBeCloseTo(3, 12);
        expect(r.position[0]).toBeCloseTo(0.25, 12);
        expect(r.position[2]).toBeCloseTo(-0.5, 12);
        expect(r.normal[1]).toBeCloseTo(1, 12);
    });

    it('abaixo do quadrado a normal vira para o ponto', () => {
        expect(closestOnMesh(vertices, triangles, [0, -2, 0]).normal[1]).toBeCloseTo(-1, 12);
    });

    it('fora do quadrado o mais perto é a borda ou o canto', () => {
        const r = closestOnMesh(vertices, triangles, [4, 0, 0]);
        expect(r.distance).toBeCloseTo(3, 12);
        expect(r.position[0]).toBeCloseTo(1, 12);
        const corner = closestOnMesh(vertices, triangles, [2, 1, 2]);
        expect(corner.distance).toBeCloseTo(Math.sqrt(3), 12);
    });

    it('além do alcance nada é achado', () => {
        expect(closestOnMesh(vertices, triangles, [0, 3, 0], 2).found).toBe(false);
    });

    it('um raio para baixo acerta o quadrado; o fora dele, não', () => {
        const hit = raycastMesh(vertices, triangles, [0.5, 4, 0.5], [0, -1, 0]);
        expect(hit.hit).toBe(true);
        expect(hit.distance).toBeCloseTo(4, 12);
        expect(raycastMesh(vertices, triangles, [3, 4, 0], [0, -1, 0]).hit).toBe(false);
        expect(raycastMesh(vertices, triangles, [0, 4, 0], [0, 1, 0]).hit).toBe(false);
    });

    it('o ponto mais perto de um triângulo é o do plano dentro dele', () => {
        const q = closestOnTriangle([0.2, 5, 0.2], [0, 0, 0], [1, 0, 0], [0, 0, 1]);
        expect(q).toEqual([0.2, 0, 0.2].map((x) => expect.closeTo(x, 12)));
    });
});
