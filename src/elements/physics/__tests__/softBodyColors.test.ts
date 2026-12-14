import { describe, expect, it } from 'vitest';
import { SoftBody } from '../bodies/SoftBody';
import { DistanceConstraint, XPBD_SERIAL_COLOR } from '../constraints/DistanceConstraint';

/**
 * As cores das arestas do `SoftBody` (spec 034, T061b; na GPU desde a spec 045, T074): o solver XPBD resolve cada cor em
 * paralelo e as cores em sequência (Gauss-Seidel por cor). As arestas sobem sem cor e a GPU as colore e ordena na
 * entrada do corpo (conferido no smoke `mechanics`, caso `cores`). A restrição avulsa vai na cor serial.
 */
describe('cores das arestas do SoftBody (spec 034, T061b)', () => {
    /** Pano n × n com as estruturais e as duas diagonais de cada quadrado (o do smoke `softSurface`). */
    function cloth(n: number): SoftBody {
        const position: number[] = [];
        for (let j = 0; j < n; j++)
            for (let i = 0; i < n; i++) position.push(i * 0.05, 1, j * 0.05);
        const a: number[] = [];
        const b: number[] = [];
        const at = (i: number, j: number): number => j * n + i;
        for (let j = 0; j < n; j++)
            for (let i = 0; i < n; i++) {
                if (i + 1 < n) {
                    a.push(at(i, j));
                    b.push(at(i + 1, j));
                }
                if (j + 1 < n) {
                    a.push(at(i, j));
                    b.push(at(i, j + 1));
                }
                if (i + 1 < n && j + 1 < n) {
                    a.push(at(i, j), at(i + 1, j));
                    b.push(at(i + 1, j + 1), at(i, j + 1));
                }
            }
        return new SoftBody({ algorithm: 'XPBD', position, mass: 0.01, edges: { a, b } });
    }

    it('as arestas sobem sem cor, na ordem dada, e a faixa com zero cores: a GPU colore na entrada (T074)', () => {
        const body = cloth(16);
        const edges = body.data.edges!;
        expect(Array.from(edges.color as Uint32Array).every((c) => c === 0)).toBe(true);
        // A primeira aresta da grade é a (0, 1), na ordem dada.
        expect([(edges.i as Uint32Array)[0], (edges.j as Uint32Array)[0]]).toEqual([0, 1]);
        expect(Array.from(body.data.range!.edge_colors!)).toEqual([0]);
    });

    it('a restrição avulsa vai na cor serial', () => {
        const a = cloth(2);
        const b = cloth(2);
        const c = new DistanceConstraint({ a: { body: a, index: 0 }, b: { body: b, index: 0 } });
        expect(c.data.color).toBe(XPBD_SERIAL_COLOR);
    });
});
