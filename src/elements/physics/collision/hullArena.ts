import type { ConvexHull } from '../colliders/convexHull';

// A arena de cascos da cena de colisão (spec 046, R2): um buffer de palavras com os cascos em sequência. A forma de
// casco convexo aponta o início do cabeçalho do casco dela. O formato é o de `collision_hull.wgsl`.
//
// Cabeçalho (`HULL_HEADER_WORDS` palavras): 0 vértices · 1 faces · 2 arestas · 3 início dos vértices · 4 início das
// faces · 5 início das arestas · 6 início dos contornos (os índices absolutos na arena).
// Vértice (4 palavras): x, y, z (f32). Face (6): a normal, o deslocamento do plano (f32), o início do contorno (a
// partir do início dos contornos) e os lados. Contorno: índices de vértices. Aresta (4): os dois vértices, as duas
// faces.

/** Palavras do cabeçalho de um casco, de um vértice, de uma face e de uma aresta. */
export const HULL_HEADER_WORDS = 8;
export const HULL_VERTEX_WORDS = 4;
export const HULL_FACE_WORDS = 6;
export const HULL_EDGE_WORDS = 4;

/** Palavras reservadas no início da arena: o deslocamento 0 quer dizer "sem casco". */
export const HULL_ARENA_START = HULL_HEADER_WORDS;

/** Palavras que o casco ocupa na arena. */
export function hullWords(hull: ConvexHull): number {
    return (
        HULL_HEADER_WORDS
        + hull.vertices.length * HULL_VERTEX_WORDS
        + hull.faces.length * HULL_FACE_WORDS
        + hull.faces.reduce((total, f) => total + f.loop.length, 0)
        + hull.edges.length * HULL_EDGE_WORDS
    );
}

/** Grava o casco na arena a partir da palavra `at` (as vistas `u32` e `f32` do mesmo buffer); devolve o fim. */
export function packHull(
    hull: ConvexHull,
    u32: Uint32Array,
    f32: Float32Array,
    at: number,
): number {
    const vertices = at + HULL_HEADER_WORDS;
    const faces = vertices + hull.vertices.length * HULL_VERTEX_WORDS;
    const loops = faces + hull.faces.length * HULL_FACE_WORDS;
    const loopWords = hull.faces.reduce((total, f) => total + f.loop.length, 0);
    const edges = loops + loopWords;
    u32.set(
        [
            hull.vertices.length,
            hull.faces.length,
            hull.edges.length,
            vertices,
            faces,
            edges,
            loops,
            0,
        ],
        at,
    );
    hull.vertices.forEach((v, i) =>
        f32.set([v[0], v[1], v[2], 0], vertices + i * HULL_VERTEX_WORDS),
    );
    let loopAt = 0;
    hull.faces.forEach((f, i) => {
        const w = faces + i * HULL_FACE_WORDS;
        f32.set([f.normal[0], f.normal[1], f.normal[2], f.offset], w);
        u32.set([loopAt, f.loop.length], w + 4);
        u32.set(f.loop, loops + loopAt);
        loopAt += f.loop.length;
    });
    hull.edges.forEach((e, i) =>
        u32.set([e.a, e.b, e.faceA, e.faceB], edges + i * HULL_EDGE_WORDS),
    );
    return edges + hull.edges.length * HULL_EDGE_WORDS;
}
