import { describe, expect, it } from 'vitest';
import { Cloth } from '../bodies/Cloth';
import { SoftBody } from '../bodies/SoftBody';
import { dihedralAngle } from '../constraints/BendingConstraint';
import { MechanicalMaterial } from '../material/MechanicalMaterial';

type V = [number, number, number];

const sub = (p: V, q: V): V => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const dot = (p: V, q: V): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p: V, q: V): V => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
];
const scale = (p: V, s: number): V => [p[0] * s, p[1] * s, p[2] * s];
const add = (p: V, q: V): V => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];

/** O gradiente do ângulo como o `bending_solve.wgsl` o calcula (Bridson et al. 2003). */
function gradient(a: V, b: V, c: V, d: V): [V, V, V, V] {
    const e = sub(d, c);
    const el = Math.sqrt(dot(e, e));
    const n1 = cross(sub(c, a), sub(d, a));
    const n2 = cross(sub(d, b), sub(c, b));
    const m1 = scale(n1, 1 / dot(n1, n1));
    const m2 = scale(n2, 1 / dot(n2, n2));
    const ga = scale(m1, -el);
    const gb = scale(m2, -el);
    const gc = add(scale(m1, -dot(sub(a, d), e) / el), scale(m2, -dot(sub(b, d), e) / el));
    const gd = scale(add(add(ga, gb), gc), -1);
    return [ga, gb, gc, gd];
}

/** Uma malha de `n × n` quadrados de lado `h` no plano xz: em grade (dois triângulos por quadrado) ou equilátera. */
function sheet(
    n: number,
    h: number,
    kind: 'grade' | 'equilatera',
): { position: number[]; triangles: number[] } {
    const position: number[] = [];
    const triangles: number[] = [];
    const row = kind === 'equilatera' ? (h * Math.sqrt(3)) / 2 : h;
    for (let j = 0; j <= n; j++)
        for (let i = 0; i <= n; i++)
            position.push(i * h + (kind === 'equilatera' ? ((j % 2) * h) / 2 : 0), 0, j * row);
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
            const a = i + (n + 1) * j;
            const b = a + 1;
            const c = a + n + 1;
            const d = c + 1;
            if (kind === 'equilatera' && j % 2 === 1) triangles.push(a, c, d, a, d, b);
            else triangles.push(a, c, b, b, c, d);
        }
    return { position, triangles };
}

describe('a flexão entre triângulos vizinhos (spec 045, T071)', () => {
    it('o ângulo diedro: 0 no plano, ±π/2 dobrado em ângulo reto, com o sinal pela regra da mão direita', () => {
        const c: V = [0, 0, 0];
        const d: V = [1, 0, 0];
        expect(dihedralAngle([0.5, 1, 0], [0.5, -1, 0], c, d)).toBeCloseTo(0, 12);
        const up = dihedralAngle([0.5, 1, 0], [0.5, 0, 1], c, d);
        const down = dihedralAngle([0.5, 1, 0], [0.5, 0, -1], c, d);
        expect(Math.abs(up)).toBeCloseTo(Math.PI / 2, 12);
        expect(down).toBeCloseTo(-up, 12);
    });

    it('o gradiente do kernel é o do ângulo (diferenças finitas), e soma zero', () => {
        const p: V[] = [
            [0.5, 1, 0.2],
            [0.4, -1, -0.1],
            [0, 0, 0],
            [1, 0.1, 0.05],
        ];
        const g = gradient(p[0]!, p[1]!, p[2]!, p[3]!);
        const h = 1e-6;
        for (let i = 0; i < 4; i++)
            for (let k = 0; k < 3; k++) {
                const plus = p.map((v) => [...v] as V);
                const minus = p.map((v) => [...v] as V);
                plus[i]![k]! += h;
                minus[i]![k]! -= h;
                const fd =
                    (dihedralAngle(plus[0]!, plus[1]!, plus[2]!, plus[3]!)
                        - dihedralAngle(minus[0]!, minus[1]!, minus[2]!, minus[3]!))
                    / (2 * h);
                expect(g[i]![k]!).toBeCloseTo(fd, 6);
            }
        for (let k = 0; k < 3; k++)
            expect(g[0]![k]! + g[1]![k]! + g[2]![k]! + g[3]![k]!).toBeCloseTo(0, 12);
    });

    for (const kind of ['grade', 'equilatera'] as const)
        for (const axis of [0, 2] as const)
            it(`a energia das dobradiças do tecido é a da placa curvada num cilindro (malha ${kind}, eixo ${axis === 0 ? 'x' : 'z'})`, () => {
                const n = 40;
                const h = 0.025;
                const { position, triangles } = sheet(n, h, kind);
                const material = new MechanicalMaterial({
                    density: 1000,
                    youngModulus: 2e9,
                    poissonRatio: 0.3,
                });
                const thickness = 0.001;
                const cloth = new Cloth({ position, triangles, material, thickness });
                const bends = cloth.data.bends!;
                const D = (2e9 * thickness ** 3) / (12 * (1 - 0.3 ** 2));
                // A folha curvada num cilindro de raio R (sem esticar): a energia de flexão da placa é D/2 · κ² · área.
                const R = 2;
                const bent = (i: number): V => {
                    const s = position[3 * i + axis]!;
                    const t = s / R;
                    const out: V = [position[3 * i]!, R - R * Math.cos(t), position[3 * i + 2]!];
                    out[axis] = R * Math.sin(t);
                    return out;
                };
                const ids = ['a', 'b', 'c', 'd'] as const;
                let energy = 0;
                for (let k = 0; k < (bends.a as Uint32Array).length; k++) {
                    const [a, b, c, d] = ids.map((f) => bent((bends[f] as Uint32Array)[k]!));
                    const theta =
                        dihedralAngle(a!, b!, c!, d!) - (bends.rest_angle as Float32Array)[k]!;
                    energy += (0.5 * theta * theta) / (bends.compliance as Float32Array)[k]!;
                }
                const plate = 0.5 * D * (1 / R) ** 2 * cloth.area;
                // As dobradiças da borda faltam (a aresta de borda tem um triângulo só): um pouco abaixo da placa.
                expect(energy / plate).toBeGreaterThan(0.95);
                expect(energy / plate).toBeLessThan(1.01);
            });

    it('as dobradiças: uma por aresta interna, sem cor (a GPU colore na entrada, T074)', () => {
        const { position, triangles } = sheet(16, 0.05, 'grade');
        const cloth = new Cloth({
            position,
            triangles,
            material: new MechanicalMaterial({ youngModulus: 1e6 }),
        });
        expect(Array.from(cloth.data.bends!.color as Uint32Array).every((c) => c === 0)).toBe(true);
        expect(Array.from(cloth.data.range!.bend_colors!)).toEqual([0]);
        // As arestas internas da grade n × n com diagonais: 2n(n + 1) + n² arestas, 4n na borda — 3n² − 2n.
        expect(cloth.bendCount).toBe(3 * 16 * 16 - 2 * 16);
    });

    it('a casca rígida (C26): a chapa de plástico de 2 mm é casca, o algodão não; a faixa e o rascunho dela', () => {
        const { position, triangles } = sheet(4, 0.025, 'grade');
        const plastic = new Cloth({
            position,
            triangles,
            thickness: 0.002,
            material: new MechanicalMaterial({
                density: 1200,
                youngModulus: 3e9,
                poissonRatio: 0.3,
            }),
        });
        expect(plastic.shell).toBe(true);
        expect(Array.from(plastic.data.range!.shell!)).toEqual([1]);
        const scratch = plastic.getDescriptors().find((d) => d.id === 'scratch');
        expect(scratch?.count).toBe(5 * (plastic.edgeCount + plastic.bendCount));
        const cotton = new Cloth({
            ...sheet(4, 0.04, 'grade'),
            thickness: 0.0005,
            material: new MechanicalMaterial({
                density: 1500,
                youngModulus: 5e6,
                poissonRatio: 0.3,
            }),
        });
        expect(cotton.shell).toBe(false);
        expect(Array.from(cotton.data.range!.shell!)).toEqual([0]);
        expect(cotton.getDescriptors().some((d) => d.id === 'scratch')).toBe(false);
    });

    it('sem material, o tecido não tem flexão; dobradiça repetindo partícula e fora do XPBD são erro', () => {
        const { position, triangles } = sheet(2, 0.1, 'grade');
        expect(new Cloth({ position, triangles }).bendCount).toBe(0);
        const bends = { a: [0], b: [1], c: [2], d: [2], compliance: 0 };
        expect(
            () => new SoftBody({ position: [0, 0, 0, 1, 0, 0, 0, 1, 0], mass: 1, bends }),
        ).toThrow(/repete/);
        expect(
            () =>
                new SoftBody({
                    solver: 'FEM',
                    position: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
                    tetrahedra: [0, 1, 2, 3],
                    bends: { a: [0], b: [1], c: [2], d: [3], compliance: 0 },
                }),
        ).toThrow(/XPBD/);
    });
});
