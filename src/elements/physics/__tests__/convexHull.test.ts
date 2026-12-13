import { describe, expect, it } from 'vitest';
import { convexHull, type ConvexHull } from '../colliders/convexHull';

type Vec3 = readonly [number, number, number];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function random(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

/** As propriedades de todo casco: os pontos dentro, as faces planas e viradas para fora, convexas, e V − E + F = 2. */
function checkHull(hull: ConvexHull, flat: readonly number[]): void {
    const size = Math.max(...flat.map(Math.abs), 1e-30);
    for (let i = 0; i < flat.length; i += 3) {
        const p: Vec3 = [flat[i]!, flat[i + 1]!, flat[i + 2]!];
        for (const f of hull.faces) expect(dot(f.normal, p) - f.offset).toBeLessThan(1e-7 * size);
    }
    for (const f of hull.faces) {
        expect(Math.hypot(...f.normal)).toBeCloseTo(1, 12);
        expect(f.loop.length).toBeGreaterThanOrEqual(3);
        for (const v of f.loop)
            expect(Math.abs(dot(f.normal, hull.vertices[v]!) - f.offset)).toBeLessThan(1e-7 * size);
        // O contorno vira sempre para o mesmo lado, em volta da normal (convexo, anti-horário vista de fora).
        f.loop.forEach((v, k) => {
            const a = hull.vertices[v]!;
            const b = hull.vertices[f.loop[(k + 1) % f.loop.length]!]!;
            const c = hull.vertices[f.loop[(k + 2) % f.loop.length]!]!;
            const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            const bc: Vec3 = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
            const turn: Vec3 = [
                ab[1] * bc[2] - ab[2] * bc[1],
                ab[2] * bc[0] - ab[0] * bc[2],
                ab[0] * bc[1] - ab[1] * bc[0],
            ];
            expect(dot(turn, f.normal)).toBeGreaterThan(0);
        });
    }
    expect(hull.vertices.length - hull.edges.length + hull.faces.length).toBe(2);
    // Cada aresta junta duas faces distintas que a têm no contorno.
    for (const e of hull.edges) {
        expect(e.faceA).not.toBe(e.faceB);
        for (const f of [e.faceA, e.faceB]) {
            expect(hull.faces[f]!.loop).toContain(e.a);
            expect(hull.faces[f]!.loop).toContain(e.b);
        }
    }
}

describe('o casco convexo de pontos (spec 046, R2)', () => {
    it('o cubo com pontos por dentro e nas faces: 8 vértices, 6 faces de quatro lados, 12 arestas', () => {
        const flat: number[] = [];
        for (const x of [-1, 1])
            for (const y of [-1, 1]) for (const z of [-1, 1]) flat.push(x, y, z);
        // Pontos dentro, no meio de faces e no meio de arestas: não são cantos.
        flat.push(0, 0, 0, 0.3, -0.2, 0.5, 1, 0, 0, 0, 1, 0.5, 1, 1, 0, -1, 0, 1);
        const hull = convexHull(flat);
        expect(hull.vertices).toHaveLength(8);
        expect(hull.faces).toHaveLength(6);
        expect(hull.edges).toHaveLength(12);
        for (const f of hull.faces) expect(f.loop).toHaveLength(4);
        checkHull(hull, flat);
    });

    it('o tetraedro: 4 vértices, 4 faces, 6 arestas, em qualquer ordem dos pontos', () => {
        const flat = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
        for (const order of [
            [0, 1, 2, 3],
            [3, 2, 1, 0],
            [1, 3, 0, 2],
        ]) {
            const hull = convexHull(order.flatMap((i) => flat.slice(3 * i, 3 * i + 3)));
            expect([hull.vertices.length, hull.faces.length, hull.edges.length]).toEqual([4, 4, 6]);
            checkHull(hull, flat);
        }
    });

    it('pontos sobre uma esfera: todos são vértices; pontos numa nuvem: só os de fora', () => {
        const r = random(46);
        const sphere: number[] = [];
        for (let i = 0; i < 60; i++) {
            const z = 2 * r() - 1;
            const phi = 2 * Math.PI * r();
            sphere.push(
                Math.sqrt(1 - z * z) * Math.cos(phi),
                Math.sqrt(1 - z * z) * Math.sin(phi),
                z,
            );
        }
        const hull = convexHull(sphere);
        expect(hull.vertices).toHaveLength(60);
        checkHull(hull, sphere);
        const cloud: number[] = [];
        for (let i = 0; i < 300; i++) cloud.push(r() - 0.5, 2 * (r() - 0.5), 0.5 * (r() - 0.5));
        const inner = convexHull(cloud);
        expect(inner.vertices.length).toBeLessThan(100);
        checkHull(inner, cloud);
    });

    it('um prisma de base de seis lados: as tampas são faces de seis lados', () => {
        const flat: number[] = [];
        for (const y of [-0.5, 0.5])
            for (let k = 0; k < 6; k++)
                flat.push(Math.cos((k * Math.PI) / 3), y, Math.sin((k * Math.PI) / 3));
        const hull = convexHull(flat);
        expect(hull.vertices).toHaveLength(12);
        expect(hull.faces).toHaveLength(8);
        expect(hull.faces.filter((f) => f.loop.length === 6)).toHaveLength(2);
        expect(hull.edges).toHaveLength(18);
        checkHull(hull, flat);
    });

    it('recusa menos de quatro pontos, coordenada não finita e pontos num plano', () => {
        expect(() => convexHull([0, 0, 0, 1, 0, 0, 0, 1, 0])).toThrow(RangeError);
        expect(() => convexHull([0, 0, 0, 1, 0, 0, 0, 1, 0, Number.NaN, 0, 1])).toThrow(RangeError);
        expect(() => convexHull([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0.3, 0.2, 0])).toThrow(
            /plano/,
        );
        expect(() => convexHull([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3])).toThrow(/plano/);
    });
});
