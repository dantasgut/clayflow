import { describe, expect, it } from 'vitest';
import {
    angleOf,
    angleReference,
    bondReference,
    exclusionsReference,
    torsionOf,
    torsionReference,
    type BondReferenceResult,
} from '../../reference/bonds';
import { composeWgsl } from '../../../../scene/shaders/composeWgsl';
import { Angle } from '../Angle';
import { Bond } from '../Bond';
import { PairBody } from '../PairBody';
import { PairDomain } from '../PairDomain';
import { PAIR_BOND_RIGID, PairAngleSchema, PairBondSchema, PairTorsionSchema } from '../schemas';
import { angleForce, bondForce, bondRigid, pairStep, torsionForce } from '../shaders';
import { Species } from '../Species';
import { Torsion } from '../Torsion';
import { SoftBody } from '../../../physics/bodies/SoftBody';

// As ligações na referência de 64 bits (spec 047, T096): a força de cada uma é o gradiente da energia dela.

type P = [number, number, number];

/** Confere as forças de `at(pontos)` contra a derivada numérica da energia e que somam zero. */
function checkGradient(points: P[], at: (p: P[]) => BondReferenceResult): void {
    const h = 1e-6;
    const { forces } = at(points);
    const total = [0, 0, 0];
    points.forEach((_, n) => {
        for (let k = 0; k < 3; k++) {
            const moved = (delta: number): number => {
                const copy = points.map((p) => [...p] as P);
                copy[n]![k]! += delta;
                return at(copy).energy;
            };
            expect(forces[n]![k]).toBeCloseTo(-(moved(h) - moved(-h)) / (2 * h), 5);
            total[k]! += forces[n]![k]!;
        }
    });
    for (const sum of total) expect(Math.abs(sum)).toBeLessThan(1e-9);
}

const A: P = [0.1, 0.9, -0.2];
const B: P = [0.0, 0.0, 0.1];
const C: P = [1.1, -0.2, 0.3];
const D: P = [1.4, 0.5, 1.2];

describe('ligações: a referência de 64 bits (spec 047, T096)', () => {
    it('distância: ½·k·(d − d₀)², a força ao longo da ligação e nula no repouso', () => {
        checkGradient([A, C], ([a, b]) => bondReference(a!, b!, 0.8, 30));
        const rest = bondReference([0, 0, 0], [0.8, 0, 0], 0.8, 30);
        expect(rest.energy).toBe(0);
        expect(Math.abs(rest.forces[0]![0])).toBe(0);
        // Esticada, puxa uma para a outra.
        const pulled = bondReference([0, 0, 0], [1, 0, 0], 0.8, 30);
        expect(pulled.energy).toBeCloseTo(0.5 * 30 * 0.04, 12);
        expect(pulled.forces[0]![0]).toBeCloseTo(6, 12);
        expect(pulled.forces[1]![0]).toBeCloseTo(-6, 12);
    });

    it('ângulo: ½·k·(θ − θ₀)² com o vértice no meio', () => {
        checkGradient([A, B, C], ([a, b, c]) => angleReference(a!, b!, c!, 1.9, 12));
        expect(angleOf([1, 0, 0], [0, 0, 0], [0, 2, 0])).toBeCloseTo(Math.PI / 2, 12);
        const rest = angleReference([1, 0, 0], [0, 0, 0], [0, 2, 0], Math.PI / 2, 12);
        expect(rest.energy).toBeCloseTo(0, 20);
        // Fechado demais, abre: a força em cada ponta afasta-a da outra.
        const closed = angleReference([1, 0, 0], [0, 0, 0], [0, 1, 0], 2, 12);
        expect(closed.forces[0]![1]).toBeLessThan(0);
        expect(closed.forces[2]![0]).toBeLessThan(0);
    });

    it('torção: k·(1 + cos(n·φ − φ₀)), com o ângulo de −π a π', () => {
        for (const n of [1, 2, 3])
            checkGradient([A, B, C, D], ([a, b, c, d]) =>
                torsionReference(a!, b!, c!, d!, 0.4, 2.5, n),
            );
        // Cis (as pontas do mesmo lado): φ = 0; trans: π.
        expect(torsionOf([0, 1, 0], [0, 0, 0], [1, 0, 0], [1, 1, 0])).toBeCloseTo(0, 12);
        expect(Math.abs(torsionOf([0, 1, 0], [0, 0, 0], [1, 0, 0], [1, -1, 0]))).toBeCloseTo(
            Math.PI,
            12,
        );
        expect(
            torsionReference([0, 1, 0], [0, 0, 0], [1, 0, 0], [1, 1, 0], 0, 2.5, 3).energy,
        ).toBeCloseTo(5, 12);
    });

    it('as exclusões derivadas: as partículas a até n ligações', () => {
        // Uma cadeia 0–1–2–3–4 e uma partícula solta.
        const bonds: [number, number][] = [
            [0, 1],
            [1, 2],
            [2, 3],
            [3, 4],
        ];
        expect(exclusionsReference(6, bonds, 1)).toEqual([[1], [0, 2], [1, 3], [2, 4], [3], []]);
        expect(exclusionsReference(6, bonds, 2)[0]).toEqual([1, 2]);
        expect(exclusionsReference(6, bonds, 3)[0]).toEqual([1, 2, 3]);
        expect(exclusionsReference(6, bonds, 3)[2]).toEqual([0, 1, 3, 4]);
        // Um anel não repete ninguém.
        expect(
            exclusionsReference(
                3,
                [
                    [0, 1],
                    [1, 2],
                    [2, 0],
                ],
                2,
            ),
        ).toEqual([
            [1, 2],
            [0, 2],
            [0, 1],
        ]);
    });
});

describe('ligações: os recursos, as exclusões do corpo e os programas (spec 047, T088–T092)', () => {
    const bead = new Species({ mass: 2 });
    const domain = (): PairDomain =>
        new PairDomain({ species: [bead], size: [20, 20, 20], timeStep: 0.004 });
    const chain = (reach?: number, rigid = false): PairBody =>
        new PairBody({
            domain: domain(),
            species: bead,
            positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4, 0, 0, 9, 9, 9],
            bonds: { pairs: [0, 1, 1, 2, 2, 3, 3, 4], restLength: 1, stiffness: 100, rigid },
            angles: { triples: [0, 1, 2, 1, 2, 3], restAngle: [2, 2.5], stiffness: 10 },
            torsions: { quads: [0, 1, 2, 3], stiffness: 3, multiplicity: 2, phase: 0.5 },
            ...(reach === undefined ? {} : { exclusionReach: reach }),
        });

    it('o corpo guarda as ligações por tipo com os índices locais e deriva as exclusões como a referência', () => {
        const body = chain();
        expect(body.counts).toEqual({ bonds: 4, angles: 2, torsions: 1, exclusions: 14 });
        const {
            bonds,
            angles,
            torsions,
            exclusions,
            body: particles,
        } = body.data as unknown as Record<string, Record<string, Float32Array>>;
        expect([...bonds!.i!]).toEqual([0, 1, 2, 3]);
        expect([...bonds!.j!]).toEqual([1, 2, 3, 4]);
        expect([...bonds!.stiffness!]).toEqual([100, 100, 100, 100]);
        expect([...bonds!.flags!]).toEqual([0, 0, 0, 0]);
        expect([...angles!.j!]).toEqual([1, 2]);
        expect([...angles!.rest!]).toEqual([2, 2.5]);
        expect([...torsions!.l!]).toEqual([3]);
        expect([...torsions!.multiplicity!]).toEqual([2]);
        // As exclusões: a lista de cada partícula, uma depois da outra (o começo e quantas no registro dela).
        for (const reach of [1, 2, 3]) {
            const b = chain(reach);
            const expected = exclusionsReference(
                6,
                [
                    [0, 1],
                    [1, 2],
                    [2, 3],
                    [3, 4],
                ],
                reach,
            );
            const data = b.data as unknown as Record<string, Record<string, Float32Array>>;
            const first = [...data.body!.excl_first!];
            const count = [...data.body!.excl_count!];
            const others = [...data.exclusions!.other!];
            expected.forEach((list, i) => {
                expect(others.slice(first[i]!, first[i]! + count[i]!)).toEqual(list);
            });
        }
        expect([...particles!.excl_count!]).toEqual([2, 3, 4, 3, 2, 0]);
        expect([...exclusions!.other!].length).toBe(14);
        expect(chain(0).counts.exclusions).toBe(0);
        // Os descritores: os pools por tipo, com os slots das partículas resolvidos pela C2.
        const descriptors = body.getDescriptors();
        const of = (id: string) => descriptors.find((d) => d.id === id);
        expect(of('bonds')).toMatchObject({
            schema: PairBondSchema,
            count: 4,
            slotRefs: { i: 'self:body', j: 'self:body' },
        });
        expect(of('angles')).toMatchObject({ schema: PairAngleSchema, count: 2 });
        expect(of('torsions')).toMatchObject({ schema: PairTorsionSchema, count: 1 });
        expect(of('exclusions')).toMatchObject({ count: 14, slotRefs: { other: 'self:body' } });
        expect(of('body')?.slotRefs).toMatchObject({ excl_first: 'self:exclusions' });
        expect(of('bondRange')).toBeUndefined();
        // Sem ligações: nenhum descritor a mais.
        const plain = new PairBody({ domain: domain(), species: bead, positions: [0, 0, 0] });
        expect(plain.getDescriptors().some((d) => d.id === 'bonds' || d.id === 'exclusions')).toBe(
            false,
        );
        expect(plain.getDescriptors().find((d) => d.id === 'body')?.slotRefs).toBeUndefined();
    });

    it('as ligações rígidas: a marca, a faixa do corpo e os graus de liberdade da temperatura', () => {
        const body = chain(2, true);
        const data = body.data as unknown as Record<string, Record<string, Float32Array>>;
        expect([...data.bonds!.flags!]).toEqual(Array(4).fill(PAIR_BOND_RIGID.value));
        expect(body.rigid).toBe(4);
        expect(body.getDescriptors().find((d) => d.id === 'bondRange')).toMatchObject({
            count: 1,
            slotRefs: { first: 'self:bonds' },
        });
        expect([...data.bondRange!.count!]).toEqual([4]);
        // 6 partículas, 4 ligações rígidas: 14 graus de liberdade.
        expect(body.temperature(7, 1)).toBe(1);
        expect(chain().temperature(9, 1)).toBe(1);
    });

    it('o passo estável conta as ligações: o período da vibração mais rápida sobre 40', () => {
        const d = domain();
        const body = new PairBody({
            domain: d,
            species: bead,
            positions: [0, 0, 0, 1, 0, 0],
            bonds: { pairs: [0, 1], restLength: 1, stiffness: 100 },
        });
        // Massa reduzida 1, rigidez 100: período 2π/10.
        expect(body.stableStep).toBeCloseTo((2 * Math.PI) / 10 / 40, 12);
        expect(d.bondStableStep).toBe(body.stableStep);
        // A ligação rígida não vibra.
        expect(chain(2, true).stableStep).toBeGreaterThan(body.stableStep);
    });

    it('o corpo confere os índices e o limite de exclusões', () => {
        const base = { domain: domain(), species: bead, positions: [0, 0, 0, 1, 0, 0] };
        expect(() => new PairBody({ ...base, bonds: { pairs: [0, 2], restLength: 1 } })).toThrow(
            /fora do corpo/,
        );
        expect(() => new PairBody({ ...base, bonds: { pairs: [0], restLength: 1 } })).toThrow(
            /2 índices/,
        );
        expect(
            () =>
                new PairBody({ ...base, angles: { triples: [0, 1], restAngle: 1, stiffness: 1 } }),
        ).toThrow(/3 índices/);
        expect(() => new PairBody({ ...base, exclusionReach: -1 })).toThrow(/exclusionReach/);
        // Uma estrela de 40 pontas: o centro passaria do limite de exclusões.
        const star = Array.from({ length: 41 }, (_, i) => [i, 0, 0]).flat();
        const pairs = Array.from({ length: 40 }, (_, i) => [0, i + 1]).flat();
        expect(
            () =>
                new PairBody({
                    domain: domain(),
                    species: bead,
                    positions: star,
                    bonds: { pairs, restLength: 1 },
                }),
        ).toThrow(/exclusões/);
    });

    it('as ligações avulsas: entre partículas de corpos de pares, com os slots resolvidos pela C2', () => {
        const d = domain();
        const a = new PairBody({ domain: d, species: bead, positions: [0, 0, 0, 1, 0, 0] });
        const b = new PairBody({ domain: d, species: bead, positions: [2, 0, 0, 3, 0, 0] });
        const at = (body: PairBody, index: number) => ({ body, index });
        const bond = new Bond({ a: at(a, 1), b: at(b, 0), restLength: 1, stiffness: 50 });
        expect(bond.getDescriptors()[0]).toMatchObject({
            schema: PairBondSchema,
            slotRefs: { i: 'ref:body', j: 'ref:body' },
        });
        expect(bond.data).toMatchObject({ rest: 1, stiffness: 50, flags: 0 });
        const angle = new Angle({
            a: at(a, 0),
            b: at(a, 1),
            c: at(b, 0),
            restAngle: 2,
            stiffness: 5,
        });
        expect(angle.getDescriptors()[0]).toMatchObject({
            schema: PairAngleSchema,
            slotRefs: { i: 'ref:body', j: 'ref:body', k: 'ref:body' },
        });
        const torsion = new Torsion({
            a: at(a, 0),
            b: at(a, 1),
            c: at(b, 0),
            d: at(b, 1),
            stiffness: 2,
        });
        expect(torsion.data).toMatchObject({ phase: 0, multiplicity: 1 });
        expect(torsion.getDescriptors()[0]).toMatchObject({ schema: PairTorsionSchema });
        expect(() => new Bond({ a: at(a, 0), b: at(a, 1), restLength: 0, stiffness: 1 })).toThrow(
            /restLength/,
        );
        expect(
            () => new Angle({ a: at(a, 0), b: at(a, 1), c: at(b, 0), restAngle: 4, stiffness: 1 }),
        ).toThrow(/restAngle/);
        expect(
            () =>
                new Torsion({
                    a: at(a, 0),
                    b: at(a, 1),
                    c: at(b, 0),
                    d: at(b, 1),
                    stiffness: 1,
                    multiplicity: 1.5,
                }),
        ).toThrow(/multiplicity/);
        // Só entre partículas de pares.
        const soft = new SoftBody({ algorithm: 'XPBD', position: [0, 0, 0], mass: 1 });
        expect(
            () =>
                new Bond({ a: at(a, 0), b: { body: soft, index: 0 }, restLength: 1, stiffness: 1 }),
        ).toThrow(/PairBody/);
    });

    it('os programas: a ligação com partícula morta não age, a rígida fica fora da força, as exclusões saem do par', () => {
        const bond = composeWgsl(bondForce).spec.source;
        expect(bond).toContain('if (!pair_alive(bond.i) || !pair_alive(bond.j)) { return; }');
        expect(bond).toContain('if ((bond.flags & PAIR_BOND_RIGID) != 0u) { return; }');
        expect(composeWgsl(angleForce).spec.source).toContain(
            '!pair_alive(angle.i) || !pair_alive(angle.j) || !pair_alive(angle.k)',
        );
        expect(composeWgsl(torsionForce).spec.source).toContain('!pair_alive(t.l)');
        const rigid = composeWgsl(bondRigid).spec.source;
        expect(rigid).toContain('pair_alive(bond.i) && pair_alive(bond.j)');
        expect(rigid).toContain('fn bond_rigid_mark_main');
        const step = composeWgsl(pairStep).spec.source;
        expect(step).toContain(
            'if (j == i || pair_excluded(me.excl_first, me.excl_count, j)) { continue; }',
        );
        expect(step).toContain('let bonded = pair_take(i);');
    });
});
