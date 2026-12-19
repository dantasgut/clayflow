import { describe, expect, it } from 'vitest';
import { realizeTable } from '../set/points';
import {
    box,
    compact,
    convertDomain,
    cylinder,
    disc,
    displace,
    distributeOnMesh,
    grid,
    prefixSum,
    realizeInstances,
    recomputeNormals,
    reduce,
    sequence,
    setPosition,
    sort,
    sphere,
    storeAttribute,
    transform,
    type ReferenceMesh,
} from '../reference/set';

// Referências em CPU dos nós de conjunto (spec 031, T077): as regras em amostras fixas — orientação, contagens,
// determinismo da distribuição e as primitivas.

/** Normal da face (b − a) × (c − a) do triângulo `t`. */
function faceNormal(m: ReferenceMesh, t: number): number[] {
    const p = (k: number) => [0, 1, 2].map((j) => m.vertices[m.triangles[t * 3 + k]! * 8 + j]!);
    const [a, b, c] = [p(0), p(1), p(2)];
    const e1 = b.map((x, j) => x - a[j]!);
    const e2 = c.map((x, j) => x - a[j]!);
    return [
        e1[1]! * e2[2]! - e1[2]! * e2[1]!,
        e1[2]! * e2[0]! - e1[0]! * e2[2]!,
        e1[0]! * e2[1]! - e1[1]! * e2[0]!,
    ];
}

describe('referências dos nós de conjunto', () => {
    it('grid: (v, 0, u) como o plano pronto, uv nos cantos, triângulos anti-horários vistos de +y', () => {
        const m = grid(4, 3, 2, 1);
        expect(m.vertices.length / 8).toBe(12);
        expect(m.triangles.length / 3).toBe(12);
        // Vértice (iu = 3, iv = 0): u = +1 (z), v = −0,5 (x).
        expect([...m.vertices.subarray(3 * 8, 4 * 8)]).toEqual([-0.5, 0, 1, 0, 1, 0, 1, 0]);
        for (let t = 0; t < 12; t++) {
            const n = faceNormal(m, t);
            expect(n[1]).toBeGreaterThan(0);
            expect(Math.abs(n[0]!) + Math.abs(n[2]!)).toBeLessThan(1e-12);
        }
    });

    it('displace e recomputeNormals: altura ao longo da normal; plano inclinado tem a normal da face', () => {
        const flat = grid(5, 5, 2, 2);
        const lifted = displace(flat, (p) => 0.5 * p[0], 2);
        // y = x: normal (−1, 1, 0)/√2 em todos os vértices.
        const m = recomputeNormals(lifted);
        for (let k = 0; k < 25; k++) {
            expect(m.vertices[k * 8 + 1]).toBeCloseTo(m.vertices[k * 8]!, 12);
            expect(m.vertices[k * 8 + 3]).toBeCloseTo(-Math.SQRT1_2, 12);
            expect(m.vertices[k * 8 + 4]).toBeCloseTo(Math.SQRT1_2, 12);
            expect(m.vertices[k * 8 + 5]).toBeCloseTo(0, 12);
        }
    });

    it('distributeOnMesh: determinística, dentro dos triângulos, densidade 1 aceita todos e 0 nenhum', () => {
        const m = grid(6, 6, 2, 2);
        const all = distributeOnMesh(m, () => 1, 3, 11);
        expect(all.points.length / 6).toBe(50 * 3);
        expect(distributeOnMesh(m, () => 0, 3, 11).points.length).toBe(0);
        const half = distributeOnMesh(m, (p) => (p[0] > 0 ? 1 : 0), 3, 11);
        expect(half.points).toEqual(distributeOnMesh(m, (p) => (p[0] > 0 ? 1 : 0), 3, 11).points);
        for (let i = 0; i < half.points.length / 6; i++) {
            expect(half.points[i * 6]).toBeGreaterThan(0);
            expect(half.points[i * 6 + 1]).toBe(0);
            expect(half.points[i * 6 + 4]).toBe(1);
            expect(Math.abs(half.points[i * 6 + 2]!)).toBeLessThanOrEqual(1);
        }
        expect(distributeOnMesh(m, () => 1, 3, 12).points).not.toEqual(all.points);
    });

    it('realizeInstances: esfera por ponto, normais unitárias radiais, triângulos para fora', () => {
        const m = realizeInstances(Float64Array.from([1, 2, 3, 0, 1, 0]), 0.5, 6, 4);
        expect(m.vertices.length / 8).toBe(7 * 5);
        expect(m.triangles.length / 3).toBe(48);
        for (let k = 0; k < 35; k++) {
            const d = [0, 1, 2].map((j) => (m.vertices[k * 8 + j]! - [1, 2, 3][j]!) / 0.5);
            expect(Math.hypot(...d)).toBeCloseTo(1, 12);
            expect(m.vertices[k * 8 + 3]).toBeCloseTo(d[0]!, 12);
        }
        for (let t = 0; t < 48; t++) {
            const n = faceNormal(m, t);
            if (Math.hypot(...n) < 1e-12) continue; // polos
            const c = [0, 1, 2].map(
                (j) =>
                    [0, 1, 2].reduce((s, k) => s + m.vertices[m.triangles[t * 3 + k]! * 8 + j]!, 0)
                        / 3
                    - [1, 2, 3][j]!,
            );
            expect(n[0]! * c[0]! + n[1]! * c[1]! + n[2]! * c[2]!).toBeGreaterThan(0);
        }
    });

    it('realizeTable: a tabela da GPU é a da referência em f32', () => {
        const t = realizeTable(8, 6);
        expect(t[2 * 3]).toBeCloseTo(1, 6); // sen(π/2)
        expect(t[2 * (7 + 2)]).toBeCloseTo(0, 6); // cos(π/2)
    });

    it('primitivas', () => {
        const v = [5, 0, 3, 0, 0, 9, 1];
        expect([...prefixSum(v)]).toEqual([0, 5, 5, 8, 8, 8, 17]);
        expect([...prefixSum(v, true)]).toEqual([5, 5, 8, 8, 8, 17, 18]);
        expect([...sort([0x13, 0x02, 0x21, 0x12], 4)]).toEqual([0x21, 0x02, 0x12, 0x13]);
        expect([...sort(v)]).toEqual([0, 0, 0, 1, 3, 5, 9]);
        expect([...compact(v)]).toEqual([0, 2, 5, 6]);
        expect([reduce(v, 'sum'), reduce(v, 'min'), reduce(v, 'max'), reduce([], 'max')]).toEqual([
            18, 0, 9, 0,
        ]);
        expect([...sequence(4, 10, 3)]).toEqual([10, 13, 16, 19]);
    });
});

describe('referência dos atributos e da posição por regra (spec 049, T014)', () => {
    // Dois triângulos num quadrado de lado 2 no plano y = 0, com um vértice a mais sem face.
    const quad: ReferenceMesh = {
        vertices: Float64Array.from(
            [
                [-1, 0, -1, 0, 1, 0, 0, 0],
                [1, 0, -1, 0, 1, 0, 1, 0],
                [-1, 0, 1, 0, 1, 0, 0, 1],
                [1, 0, 1, 0, 1, 0, 1, 1],
                [5, 5, 5, 0, 1, 0, 0, 0],
            ].flat(),
        ),
        triangles: Uint32Array.from([0, 2, 1, 1, 2, 3]),
    };

    it('storeAttribute por ponto: a regra em cada vértice; por face: no centro, com a normal da face', () => {
        expect([...storeAttribute(quad, 'point', (e) => e.position[0] + e.index)]).toEqual([
            -1, 2, 1, 4, 9,
        ]);
        const centers = storeAttribute(quad, 'face', (e) => e.position[0]);
        expect(centers[0]).toBeCloseTo(-1 / 3, 12);
        expect(centers[1]).toBeCloseTo(1 / 3, 12);
        // (b − a) × (c − a) dos dois triângulos aponta para +y.
        expect([...storeAttribute(quad, 'face', (e) => e.normal[1])]).toEqual([1, 1]);
    });

    it('convertDomain: de ponto para face, a média dos três; de face para ponto, a média das faces do vértice', () => {
        const byPoint = [3, 6, 9, 12, 100];
        expect([...convertDomain(quad, byPoint, 'point')]).toEqual([6, 9]);
        // Os vértices 1 e 2 tocam as duas faces; o 0 só a primeira, o 3 só a segunda; o 4 nenhuma (fica como estava).
        expect([...convertDomain(quad, [10, 20], 'face', [0, 0, 0, 0, 7])]).toEqual([
            10, 15, 15, 20, 7,
        ]);
    });

    it('setPosition: só os selecionados andam; sem regras, nada muda', () => {
        const moved = setPosition(quad, {
            offset: (e) => [0, e.position[0], 0],
            selection: (e) => (e.position[0] > 0 ? 1 : 0),
        });
        const ys = Array.from({ length: 5 }, (_, k) => moved.vertices[k * 8 + 1]);
        expect(ys).toEqual([0, 1, 0, 1, 10]);
        expect([...setPosition(quad, {}).vertices]).toEqual([...quad.vertices]);
        const placed = setPosition(quad, { position: () => [1, 2, 3] });
        expect([...placed.vertices.slice(0, 3)]).toEqual([1, 2, 3]);
        expect(placed.triangles).toBe(quad.triangles);
    });
});

describe('referência das primitivas e da transformação (spec 049, T019 e T023)', () => {
    /** As normais são unitárias, e cada triângulo não degenerado gira no sentido da normal dos seus vértices. */
    function wellFormed(m: ReferenceMesh, name: string): number {
        const count = m.vertices.length / 8;
        for (let k = 0; k < count; k++) {
            const n = [3, 4, 5].map((j) => m.vertices[k * 8 + j]!);
            expect(Math.hypot(n[0]!, n[1]!, n[2]!), `${name}: normal do vértice ${k}`).toBeCloseTo(
                1,
                12,
            );
        }
        let solid = 0;
        for (let t = 0; t < m.triangles.length / 3; t++) {
            const corners = [0, 1, 2].map((k) => m.triangles[t * 3 + k]!);
            for (const v of corners)
                expect(v, `${name}: índice do triângulo ${t}`).toBeLessThan(count);
            const f = faceNormal(m, t);
            if (Math.hypot(f[0]!, f[1]!, f[2]!) < 1e-12) continue;
            solid++;
            for (const v of corners) {
                const dot = [0, 1, 2].reduce(
                    (sum, j) => sum + f[j]! * m.vertices[v * 8 + 3 + j]!,
                    0,
                );
                expect(
                    dot,
                    `${name}: o triângulo ${t} gira contra a normal do vértice ${v}`,
                ).toBeGreaterThan(0);
            }
        }
        return solid;
    }

    it('caixa: 24 vértices nos cantos, normais planas para fora, 12 triângulos', () => {
        const m = box([2, 4, 6]);
        expect(m.vertices.length / 8).toBe(24);
        expect(wellFormed(m, 'caixa')).toBe(12);
        for (let k = 0; k < 24; k++) {
            const p = [0, 1, 2].map((j) => Math.abs(m.vertices[k * 8 + j]!));
            expect(p).toEqual([1, 2, 3]);
            // A normal aponta para fora: no mesmo sentido da posição no eixo dela.
            const dot = [0, 1, 2].reduce(
                (sum, j) => sum + m.vertices[k * 8 + j]! * m.vertices[k * 8 + 3 + j]!,
                0,
            );
            expect(dot).toBeGreaterThan(0);
        }
    });

    it('esfera: todos os vértices no raio, a normal radial; só os triângulos dos polos são degenerados', () => {
        const m = sphere(2, 8, 4);
        expect(m.vertices.length / 8).toBe(9 * 5);
        for (let k = 0; k < 45; k++) {
            const p = [0, 1, 2].map((j) => m.vertices[k * 8 + j]!);
            expect(Math.hypot(p[0]!, p[1]!, p[2]!)).toBeCloseTo(2, 12);
            for (let j = 0; j < 3; j++)
                expect(m.vertices[k * 8 + 3 + j]).toBeCloseTo(p[j]! / 2, 12);
        }
        // 2 · 8 · 4 triângulos, menos um degenerado por fatia em cada polo.
        expect(wellFormed(m, 'esfera')).toBe(64 - 16);
    });

    it('cilindro: lateral e tampas para fora; sem tampas, só a lateral', () => {
        const m = cylinder(1, 1, 2, 8, true);
        expect(m.vertices.length / 8).toBe(2 * 9 + 2 * 10);
        expect(wellFormed(m, 'cilindro')).toBe(32);
        const open = cylinder(1, 1, 2, 8, false);
        expect(open.vertices.length / 8).toBe(18);
        expect(wellFormed(open, 'cilindro aberto')).toBe(16);
        // A lateral: a normal é horizontal e radial.
        expect(m.vertices[4]).toBeCloseTo(0, 12);
        expect(m.vertices[3]).toBeCloseTo(1, 12);
    });

    it('cone: o vértice em cima, a normal da lateral inclinada; metade da lateral e a tampa de cima degeneradas', () => {
        const m = cylinder(0, 1, 2, 8, true);
        // Lateral: um triângulo por fatia (o outro tem dois vértices no topo); tampas: só a de baixo.
        expect(wellFormed(m, 'cone')).toBe(8 + 8);
        // A normal da lateral em φ = 0: (altura, raio, 0) normalizada.
        expect(m.vertices[3]).toBeCloseTo(2 / Math.hypot(2, 1), 12);
        expect(m.vertices[4]).toBeCloseTo(1 / Math.hypot(2, 1), 12);
    });

    it('disco: o centro e a borda no plano, voltado para +y', () => {
        const m = disc(3, 6);
        expect(m.vertices.length / 8).toBe(8);
        expect(wellFormed(m, 'disco')).toBe(6);
        for (let k = 1; k < 8; k++)
            expect(Math.hypot(m.vertices[k * 8]!, m.vertices[k * 8 + 2]!)).toBeCloseTo(3, 12);
    });

    it('transformar: escala, rotação e translação; a normal pela inversa transposta', () => {
        const half = Math.SQRT1_2;
        // Um quarto de volta em torno de z: +x vai para +y.
        const m = transform(box([2, 2, 2]), [10, 0, 0], [0, 0, half, half], [1, 3, 1]);
        expect(wellFormed(m, 'caixa transformada')).toBe(12);
        // O vértice 0 da caixa: (1, −1, −1), normal +x. Escalado: (1, −3, −1); girado: (3, 1, −1); movido: (13, 1, −1).
        expect([...m.vertices.slice(0, 3)].map((x) => Math.round(x * 1e9) / 1e9 + 0)).toEqual([
            13, 1, -1,
        ]);
        expect([...m.vertices.slice(3, 6)].map((x) => Math.round(x * 1e9) / 1e9 + 0)).toEqual([
            0, 1, 0,
        ]);
    });
});
