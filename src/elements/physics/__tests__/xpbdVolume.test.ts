import { describe, expect, it } from 'vitest';
import { SoftBody } from '../bodies/SoftBody';
import { MechanicalMaterial } from '../material/MechanicalMaterial';

/** Um cubo de `n`³ células de lado `h` em tetraedros (seis por célula, a divisão de Kuhn). */
function cube(n: number, h: number): { position: number[]; tetrahedra: number[] } {
    const side = n + 1;
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++) position.push(x * h, y * h, z * h);
    const id = (x: number, y: number, z: number): number => x + side * (y + side * z);
    const tetrahedra: number[] = [];
    const orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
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

describe('o volume dos tetraedros no XPBD (spec 045, T073)', () => {
    it('as arestas saem dos tetraedros; os volumes somam o do cubo; a complacência é V₀/K', () => {
        const { position, tetrahedra } = cube(3, 0.1);
        const rubber = new MechanicalMaterial({
            density: 1100,
            youngModulus: 1e6,
            poissonRatio: 0.45,
        });
        const body = new SoftBody({ solver: 'XPBD', position, tetrahedra, material: rubber });
        // Arestas da malha de Kuhn n³: 3 n (n+1)² nos eixos, 3 n² (n+1) nas faces, n³ na diagonal do cubo.
        const n = 3;
        expect(body.edgeCount).toBe(3 * n * (n + 1) ** 2 + 3 * n * n * (n + 1) + n ** 3);
        expect(body.volumeCount).toBe(6 * n ** 3);
        const v = body.data.volumes!;
        const rest = Array.from(v.rest_volume as Float32Array);
        // Com sinal (a divisão de Kuhn alterna a orientação); em módulo, somam o cubo.
        expect(rest.reduce((a, b) => a + Math.abs(b), 0)).toBeCloseTo(0.3 ** 3, 6);
        const K = 1e6 / (3 * (1 - 2 * 0.45));
        const comp = v.compliance as Float32Array;
        for (let k = 0; k < rest.length; k++)
            expect((comp[k]! * K) / Math.abs(rest[k]!)).toBeCloseTo(1, 5);
        // Os da mesma cor não compartilham nó.
        const color = v.color as Uint32Array;
        const used = new Map<number, Set<number>>();
        for (let k = 0; k < color.length; k++) {
            const set = used.get(color[k]!) ?? new Set<number>();
            for (const f of ['a', 'b', 'c', 'd'] as const) {
                const i = (v[f] as Uint32Array)[k]!;
                expect(set.has(i)).toBe(false);
                set.add(i);
            }
            used.set(color[k]!, set);
        }
        // A massa de cada nó pela densidade (como no FEM).
        const pos = body.data.body.pos!;
        let mass = 0;
        for (let i = 0; i < body.count; i++) mass += 1 / pos[4 * i + 3]!;
        expect(mass).toBeCloseTo(1100 * 0.3 ** 3, 6);
    });

    it('quase incompressível (ν = 0,49): a complacência cai com K', () => {
        const { position, tetrahedra } = cube(1, 0.1);
        const soft = (nu: number): number =>
            new SoftBody({
                solver: 'XPBD',
                position,
                tetrahedra,
                material: new MechanicalMaterial({ youngModulus: 1e5, poissonRatio: nu }),
            }).data.volumes!.compliance![0]!;
        expect(soft(0.49) / soft(0.3)).toBeCloseTo((1 - 2 * 0.49) / (1 - 2 * 0.3), 5);
    });
});
