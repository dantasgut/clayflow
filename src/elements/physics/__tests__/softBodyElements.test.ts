import { describe, expect, it } from 'vitest';
import { SoftBody } from '../bodies/SoftBody';
import {
    FEM_MAX_COLORS,
    FEMBodySchema,
    FEMElementSchema,
} from '../bodies/schemas/FEMElementSchema';

// Os tetraedros de um corpo FEM (P1): as linhas da inversa da matriz de repouso, o volume, o material e as cores.

/** O tetraedro de referência: a origem e os três eixos. */
const UNIT = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Um bloco de `n³` células de lado `h`, cada uma em seis tetraedros (a divisão de Kuhn, conforme entre células). */
function kuhnBlock(n: number, h: number): { position: number[]; tetrahedra: number[] } {
    const side = n + 1;
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++) position.push(x * h, y * h, z * h);
    const id = (x: number, y: number, z: number): number => x + side * (y + side * z);
    const orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    const tetrahedra: number[] = [];
    for (let z = 0; z < n; z++)
        for (let y = 0; y < n; y++)
            for (let x = 0; x < n; x++)
                for (const order of orders) {
                    const p = [x, y, z];
                    tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    for (const axis of order) {
                        p[axis]!++;
                        tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    }
                }
    return { position, tetrahedra };
}

describe('tetraedros do SoftBody FEM (P1)', () => {
    it('o tetraedro de referência: a inversa é a identidade, o volume 1/6 e o material pelos parâmetros de Lamé', () => {
        const body = new SoftBody({
            algorithm: 'FEM',
            position: UNIT,
            mass: 1,
            tetrahedra: [0, 1, 2, 3],
            elastic: { youngModulus: 10_000, poissonRatio: 0.25 },
        });
        const e = body.data.elements!;
        expect(body.elementCount).toBe(1);
        expect([e.i0, e.i1, e.i2, e.i3].map((a) => (a as Uint32Array)[0])).toEqual([0, 1, 2, 3]);
        expect(Array.from(e.q0 as Float32Array)).toEqual([1, 0, 0, Math.fround(1 / 6)]);
        // μ = E / (2(1 + ν)) = 4000; λ = Eν / ((1 + ν)(1 − 2ν)) = 4000.
        expect(Array.from(e.q1 as Float32Array)).toEqual([0, 1, 0, 4000]);
        expect(Array.from(e.q2 as Float32Array)).toEqual([0, 0, 1, 4000]);
        expect(body.data.femBody).toEqual({ first_element: [0], element_count: [1], colors: [1] });
    });

    it('a orientação invertida é reordenada (volume positivo) e o volume zero é erro', () => {
        const flipped = new SoftBody({
            algorithm: 'FEM',
            position: UNIT,
            mass: 1,
            tetrahedra: [0, 2, 1, 3],
        });
        expect((flipped.data.elements!.q0 as Float32Array)[3]).toBeCloseTo(1 / 6, 6);
        expect(
            () =>
                new SoftBody({
                    algorithm: 'FEM',
                    position: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0],
                    mass: 1,
                    tetrahedra: [0, 1, 2, 3],
                }),
        ).toThrow(/volume zero/);
    });

    it('o bloco em tetraedros: o volume soma o do bloco, as cores não repetem nó e vêm em ordem', () => {
        const { position, tetrahedra } = kuhnBlock(3, 0.1);
        const body = new SoftBody({ algorithm: 'FEM', position, mass: 0.1, tetrahedra });
        const e = body.data.elements!;
        const n = body.elementCount;
        expect(n).toBe(3 * 3 * 3 * 6);
        const q0 = e.q0 as Float32Array;
        let volume = 0;
        for (let k = 0; k < n; k++) volume += q0[k * 4 + 3]!;
        expect(volume).toBeCloseTo(0.3 ** 3, 6);
        const color = e.color as Uint32Array;
        const colors = 1 + Math.max(...color);
        expect(colors).toBeLessThanOrEqual(FEM_MAX_COLORS);
        expect(body.data.femBody!.colors).toEqual([colors]);
        const nodes = [e.i0, e.i1, e.i2, e.i3] as Uint32Array[];
        const seen = new Set<string>();
        for (let k = 0; k < n; k++) {
            if (k > 0) expect(color[k]!).toBeGreaterThanOrEqual(color[k - 1]!);
            for (const list of nodes) {
                const key = `${color[k]}:${list[k]}`;
                expect(seen.has(key), key).toBe(false);
                seen.add(key);
            }
        }
    });

    it('os descritores: os tetraedros e a faixa do corpo nos pools deles, com os nós resolvidos na faixa do corpo', () => {
        const body = new SoftBody({
            algorithm: 'FEM',
            position: UNIT,
            mass: 1,
            tetrahedra: [0, 1, 2, 3],
        });
        const byId = new Map(body.getDescriptors().map((d) => [d.id, d]));
        expect(byId.get('elements')).toMatchObject({
            schema: FEMElementSchema,
            storage: 'pool',
            count: 1,
            slotRefs: { i0: 'self:body', i1: 'self:body', i2: 'self:body', i3: 'self:body' },
        });
        expect(byId.get('femBody')).toMatchObject({
            schema: FEMBodySchema,
            storage: 'pool',
            slotRefs: { first_element: 'self:elements' },
        });
        const plain = new SoftBody({ algorithm: 'FEM', position: UNIT, mass: 1 });
        expect(plain.getDescriptors().some((d) => d.id === 'elements')).toBe(false);
        // No XPBD os tetraedros são volumes (spec 045, T073), não elementos do FEM; no MPM, erro.
        const xpbd = new SoftBody({
            algorithm: 'XPBD',
            position: UNIT,
            mass: 1,
            tetrahedra: [0, 1, 2, 3],
        });
        expect(xpbd.getDescriptors().some((d) => d.id === 'elements')).toBe(false);
        expect(xpbd.volumeCount).toBe(1);
        expect(
            () => new SoftBody({ algorithm: 'MPM', position: UNIT, tetrahedra: [0, 1, 2, 3] }),
        ).toThrow(/são do FEM e do XPBD/);
    });
});
