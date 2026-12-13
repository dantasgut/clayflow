import { describe, expect, it } from 'vitest';
import { ConvexCollider } from '../colliders/ConvexCollider';
import {
    closestSegments,
    convexPair,
    dot,
    epa,
    gjk,
    length,
    pairClass,
    planePair,
    pointPair,
    polyhedraPair,
    polyhedronOf,
    satAxis,
    segmentPair,
    shapePair,
    sub,
    worldDistance,
    worldSupport,
    type PlacedShape,
    SAT_EDGE_RELATIVE,
} from '../reference/pairs';
import type { Quat, Vec3 } from '../reference/shapes';

function random(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

const IDENTITY: Quat = [0, 0, 0, 1];
const about = (axis: Vec3, degrees: number): Quat => {
    const l = Math.hypot(...axis);
    const half = (degrees * Math.PI) / 360;
    const s = Math.sin(half) / l;
    return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
};

const box = (half: Vec3, position: Vec3, rotation: Quat = IDENTITY, round = 0): PlacedShape => ({
    kind: 'box',
    dims: [...half, round],
    position,
    rotation,
});
const sphere = (radius: number, position: Vec3): PlacedShape => ({
    kind: 'sphere',
    dims: [radius, 0, 0, 0],
    position,
    rotation: IDENTITY,
});
const capsule = (h: number, r: number, position: Vec3, rotation: Quat = IDENTITY): PlacedShape => ({
    kind: 'capsule',
    dims: [h, r, 0, 0],
    position,
    rotation,
});
const cylinder = (
    h: number,
    r: number,
    position: Vec3,
    rotation: Quat = IDENTITY,
    round = 0,
): PlacedShape => ({
    kind: 'cylinder',
    dims: [h, r, 0, round],
    position,
    rotation,
});
const cone = (h: number, r: number, position: Vec3, rotation: Quat = IDENTITY): PlacedShape => ({
    kind: 'cone',
    dims: [h, r, 0, 0],
    position,
    rotation,
});
const prismPoints = Array.from({ length: 12 }, (_, i) => [
    0.4 * Math.cos((i % 6) * (Math.PI / 3)),
    i < 6 ? -0.3 : 0.3,
    0.4 * Math.sin((i % 6) * (Math.PI / 3)),
]).flat();
const prism = (position: Vec3, rotation: Quat = IDENTITY, round = 0): PlacedShape => {
    const c = new ConvexCollider({ points: prismPoints, round });
    return { kind: 'convex', dims: c.data.dims, position, rotation, hull: c.hull };
};

/** Direções quase uniformes na esfera. */
const DIRS: Vec3[] = Array.from({ length: 6000 }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / 6000;
    const r = Math.sqrt(1 - y * y);
    return [r * Math.cos(2.399963 * i), y, r * Math.sin(2.399963 * i)] as Vec3;
});

/**
 * A separação de duas formas convexas por outro caminho: sobre as direções n, o maior de −(h_A(−n) + h_B(n)) — a folga
 * entre os planos de apoio das duas (positiva: a distância; negativa: menos a profundidade de penetração). A melhor
 * das direções amostradas, refinada por sorteios cada vez mais próximos.
 */
function separation(a: PlacedShape, b: PlacedShape): number {
    const value = (n: Vec3): number =>
        dot(n, worldSupport(a, [-n[0], -n[1], -n[2]])) - dot(n, worldSupport(b, n));
    let best = -Infinity;
    let at: Vec3 = [0, 1, 0];
    for (const n of DIRS) {
        const v = value(n);
        if (v > best) {
            best = v;
            at = n;
        }
    }
    const r = random(3);
    for (let spread = 0.2; spread > 1e-8; spread *= 0.7)
        for (let i = 0; i < 80; i++) {
            const n: Vec3 = [
                at[0] + spread * (r() - 0.5),
                at[1] + spread * (r() - 0.5),
                at[2] + spread * (r() - 0.5),
            ];
            const l = Math.hypot(...n);
            const u: Vec3 = [n[0] / l, n[1] / l, n[2] / l];
            const v = value(u);
            if (v > best) {
                best = v;
                at = u;
            }
        }
    return best;
}

/** Pares de formas em poses sorteadas, afastados e se cobrindo. */
function scatter(
    make: (r: () => number, gap: number) => [PlacedShape, PlacedShape],
    count: number,
): [PlacedShape, PlacedShape][] {
    const r = random(46);
    return Array.from({ length: count }, (_, i) => make(r, 0.4 + 0.9 * (i / count)));
}
const spin = (r: () => number): Quat => about([r() - 0.5, r() - 0.5, r() - 0.5 + 1e-3], 360 * r());

describe('a fase estreita entre formas, em 64 bits (spec 046, R6)', () => {
    it('a tabela de classes: ponto com esfera, segmento com cápsula, poliedros de cantos vivos, convexos no resto', () => {
        const s = sphere(0.3, [0, 0, 0]);
        const c = capsule(0.3, 0.1, [0, 0, 0]);
        const b = box([0.3, 0.3, 0.3], [0, 0, 0]);
        const rounded = box([0.3, 0.3, 0.3], [0, 0, 0], IDENTITY, 0.05);
        const y = cylinder(0.3, 0.2, [0, 0, 0]);
        expect(pairClass(s, b)).toBe('point');
        expect(pairClass(y, s)).toBe('point');
        expect(pairClass(s, c)).toBe('point');
        expect(pairClass(c, b)).toBe('segment');
        expect(pairClass(c, c)).toBe('segment');
        expect(pairClass(b, prism([0, 0, 0]))).toBe('polyhedra');
        expect(pairClass(b, rounded)).toBe('convex');
        expect(pairClass(prism([0, 0, 0], IDENTITY, 0.02), b)).toBe('convex');
        expect(pairClass(y, b)).toBe('convex');
        expect(pairClass(cone(0.3, 0.2, [0, 0, 0]), y)).toBe('convex');
    });

    it('os pontos mais próximos de dois segmentos são os de uma procura por amostragem', () => {
        const r = random(9);
        for (let i = 0; i < 40; i++) {
            const p = [0, 1, 2, 3].map(() => [r() - 0.5, r() - 0.5, r() - 0.5] as Vec3);
            const [s, t] = closestSegments(p[0]!, p[1]!, p[2]!, p[3]!);
            const at = (a: Vec3, b: Vec3, u: number): Vec3 => [
                a[0] + (b[0] - a[0]) * u,
                a[1] + (b[1] - a[1]) * u,
                a[2] + (b[2] - a[2]) * u,
            ];
            const found = length(sub(at(p[0]!, p[1]!, s), at(p[2]!, p[3]!, t)));
            let brute = Infinity;
            for (let u = 0; u <= 60; u++)
                for (let v = 0; v <= 60; v++)
                    brute = Math.min(
                        brute,
                        length(sub(at(p[0]!, p[1]!, u / 60), at(p[2]!, p[3]!, v / 60))),
                    );
            expect(found).toBeLessThan(brute + 1e-9);
            expect(found).toBeGreaterThan(brute - 0.03);
        }
    });

    it('GJK: a distância entre convexos afastados é a folga entre os planos de apoio; os pontos estão nas superfícies', () => {
        const pairs = scatter((r, gap) => {
            const a = [
                box([0.3, 0.2, 0.25], [0, 0, 0], spin(r)),
                cylinder(0.3, 0.2, [0, 0, 0], spin(r)),
                cone(0.3, 0.25, [0, 0, 0], spin(r)),
                prism([0, 0, 0], spin(r), 0.03),
            ][Math.floor(4 * r())]!;
            const b = [
                box([0.2, 0.3, 0.2], [0.9 + gap, 0.2, 0.1], spin(r), 0.05),
                cylinder(0.25, 0.2, [0.9 + gap, 0, 0.2], spin(r)),
                prism([1 + gap, 0.1, 0], spin(r)),
            ][Math.floor(3 * r())]!;
            return [a, b];
        }, 24);
        for (const [a, b] of pairs) {
            const g = gjk(a, b);
            const want = separation(a, b);
            expect(want).toBeGreaterThan(0);
            expect(g.overlap).toBe(false);
            expect(Math.abs(g.distance - want)).toBeLessThan(2e-4);
            expect(Math.abs(worldDistance(a, g.pointA).dist)).toBeLessThan(1e-6);
            expect(Math.abs(worldDistance(b, g.pointB).dist)).toBeLessThan(1e-6);
            expect(Math.abs(length(sub(g.pointA, g.pointB)) - g.distance)).toBeLessThan(1e-9);
        }
    });

    it('EPA: a profundidade de dois convexos que se cobrem é a menor sobreposição entre os planos de apoio', () => {
        const pairs = scatter((r, gap) => {
            const a = [
                box([0.3, 0.2, 0.25], [0, 0, 0], spin(r)),
                cylinder(0.3, 0.2, [0, 0, 0], spin(r)),
                cone(0.3, 0.25, [0, 0, 0], spin(r)),
                prism([0, 0, 0], spin(r)),
            ][Math.floor(4 * r())]!;
            const b = [
                box([0.2, 0.3, 0.2], [0.25 * gap, 0.1, 0.05], spin(r), 0.05),
                cylinder(0.25, 0.2, [0.2 * gap, 0, 0.1], spin(r)),
            ][Math.floor(2 * r())]!;
            return [a, b];
        }, 24);
        for (const [a, b] of pairs) {
            const g = gjk(a, b);
            const want = separation(a, b);
            if (want > -1e-3) continue;
            expect(g.overlap).toBe(true);
            const e = epa(a, b, g.simplex);
            expect(Math.abs(e.depth + want)).toBeLessThan(2e-3);
            expect(Math.hypot(...e.normal)).toBeCloseTo(1, 9);
            // Afastar A de B pela normal, da profundidade, deixa as formas só se tocando.
            const moved: PlacedShape = {
                ...a,
                position: [
                    a.position[0] + e.normal[0] * e.depth,
                    a.position[1] + e.normal[1] * e.depth,
                    a.position[2] + e.normal[2] * e.depth,
                ],
            };
            expect(Math.abs(separation(moved, b))).toBeLessThan(4e-3);
        }
    });

    it('eixos separadores: com penetração, a separação é a menor sobreposição entre os planos de apoio (ou a de uma face pouco mais funda); afastados, não passa da distância', () => {
        const pairs = scatter((r, gap) => {
            const a =
                r() < 0.5 ? box([0.3, 0.2, 0.25], [0, 0, 0], spin(r)) : prism([0, 0, 0], spin(r));
            const shift = r() < 0.5 ? 0.3 * gap : 0.7 + 0.5 * gap;
            const b =
                r() < 0.5
                    ? box([0.2, 0.3, 0.2], [shift, 0.1, 0.05], spin(r))
                    : prism([shift, 0.05, 0.1], spin(r));
            return [a, b];
        }, 40);
        let apart = 0;
        let deep = 0;
        for (const [a, b] of pairs) {
            const axis = satAxis(polyhedronOf(a), polyhedronOf(b));
            const want = separation(a, b);
            expect(Math.hypot(...axis.axis)).toBeCloseTo(1, 9);
            if (want > 0) {
                // Afastados, a feição mais próxima pode ser um vértice contra um vértice ou contra uma aresta: nenhum
                // eixo de face nem de par de arestas dá a distância inteira. O eixo separa (positivo) e não a excede.
                apart++;
                expect(axis.separation).toBeGreaterThan(0);
                expect(axis.separation).toBeLessThan(want + 2e-3);
            } else {
                deep++;
                // A face é preferida à aresta por uma fração da profundidade (`SAT_EDGE_RELATIVE`): a separação do eixo
                // escolhido é a menor sobreposição, ou a de uma face até essa fração mais funda.
                expect(axis.separation).toBeLessThan(want + 2e-3);
                expect(axis.separation).toBeGreaterThan((1 + SAT_EDGE_RELATIVE) * want - 2e-3);
                // O GJK e o EPA, por outro algoritmo, dão a menor sobreposição.
                const g = gjk(a, b);
                expect(g.overlap).toBe(true);
                expect(Math.abs(epa(a, b, g.simplex).depth + want)).toBeLessThan(2e-3);
            }
        }
        expect(apart).toBeGreaterThan(5);
        expect(deep).toBeGreaterThan(5);
    });

    it('caixa sobre caixa de face: quatro contatos nos cantos da de cima, com a mesma profundidade e a normal da face', () => {
        const floor = box([1, 0.5, 1], [0, -0.5, 0]);
        const top = box([0.3, 0.2, 0.25], [0.1, 0.19, -0.05], about([0, 1, 0], 20));
        const contacts = polyhedraPair(top, floor, 0.05);
        expect(contacts).toHaveLength(4);
        for (const c of contacts) {
            expect(c.normal[1]).toBeCloseTo(1, 9);
            expect(c.depth).toBeCloseTo(0.01, 9);
            expect(c.point[1]).toBeCloseTo(0, 9);
        }
        // Os quatro cantos de baixo da caixa de cima.
        const corners = contacts.map((c) => Math.hypot(c.point[0] - 0.1, c.point[2] + 0.05));
        for (const d of corners) expect(d).toBeCloseTo(Math.hypot(0.3, 0.25), 9);
        // O mesmo par com os papéis trocados: a normal vira e os pontos ficam na de cima.
        const swapped = polyhedraPair(floor, top, 0.05);
        expect(swapped).toHaveLength(4);
        for (const c of swapped) {
            expect(c.normal[1]).toBeCloseTo(-1, 9);
            expect(c.depth).toBeCloseTo(0.01, 9);
        }
    });

    it('duas caixas em cruz, aresta contra aresta: um contato, no cruzamento das arestas', () => {
        const a = box([0.5, 0.1, 0.1], [0, 0.135, 0], about([1, 0, 0], 45));
        const b = box([0.1, 0.1, 0.5], [0, -0.135, 0], about([0, 0, 1], 45));
        const contacts = polyhedraPair(a, b, 0.05);
        expect(contacts).toHaveLength(1);
        const c = contacts[0]!;
        expect(c.normal[1]).toBeCloseTo(1, 6);
        // As arestas de baixo de A e de cima de B: a diagonal de 0,1·√2 de cada lado do centro.
        expect(c.depth).toBeCloseTo(2 * 0.1 * Math.SQRT2 - 0.27, 6);
        expect(Math.hypot(c.point[0], c.point[2])).toBeLessThan(1e-6);
        // A feição de aresta contra aresta leva o bit mais alto.
        expect(c.feature >>> 31).toBe(1);
    });

    it('afastados além da margem: nenhum contato; a profundidade do mais fundo é a separação', () => {
        const a = box([0.3, 0.3, 0.3], [0, 0, 0]);
        expect(polyhedraPair(a, box([0.3, 0.3, 0.3], [0.7, 0, 0]), 0.05)).toHaveLength(0);
        const r = random(12);
        for (let i = 0; i < 20; i++) {
            const b = box([0.25, 0.2, 0.3], [0.45 + 0.1 * r(), 0.2 * r(), 0.1 * r()], spin(r));
            const contacts = polyhedraPair(a, b, 0.2);
            const want = separation(a, b);
            if (want > 0.2) continue;
            expect(contacts.length).toBeGreaterThan(0);
            expect(Math.abs(Math.max(...contacts.map((c) => c.depth)) + want)).toBeLessThan(3e-3);
            for (const c of contacts) expect(Math.hypot(...c.normal)).toBeCloseTo(1, 9);
        }
    });

    it('esfera contra qualquer forma: a distância da forma no centro, menos o raio, dos dois lados do par', () => {
        const ball = sphere(0.2, [0.1, 0.45, 0.05]);
        for (const other of [
            box([0.3, 0.3, 0.3], [0, 0, 0], about([1, 1, 0], 20)),
            cylinder(0.3, 0.25, [0, 0, 0]),
            cone(0.3, 0.3, [0, 0, 0]),
            prism([0, 0, 0]),
            capsule(0.2, 0.15, [0, 0, 0], about([0, 0, 1], 90)),
        ]) {
            const [c] = pointPair(ball, other);
            const want = separation(ball, other);
            expect(Math.abs(c!.depth + want)).toBeLessThan(2e-4);
            expect(Math.abs(worldDistance(other, c!.point).dist)).toBeLessThan(1e-9);
            const [d] = pointPair(other, ball);
            expect(d!.depth).toBeCloseTo(c!.depth, 9);
            expect(dot(d!.normal, c!.normal)).toBeCloseTo(-1, 9);
            expect(Math.abs(worldDistance(ball, d!.point).dist)).toBeLessThan(1e-9);
        }
    });

    it('cápsula: deitada numa face, dois contatos nas pontas; em pé, um; contra outra cápsula, os eixos mais próximos', () => {
        const floor = box([1, 0.5, 1], [0, -0.5, 0]);
        const lying = capsule(0.4, 0.1, [0, 0.09, 0], about([0, 0, 1], 90));
        const flat = segmentPair(lying, floor, 0.02);
        expect(flat).toHaveLength(2);
        for (const c of flat) {
            expect(c.depth).toBeCloseTo(0.01, 9);
            expect(c.normal[1]).toBeCloseTo(1, 9);
            expect(Math.abs(c.point[0])).toBeCloseTo(0.4, 9);
        }
        const standing = segmentPair(capsule(0.4, 0.1, [0, 0.49, 0]), floor, 0.02);
        expect(standing).toHaveLength(1);
        expect(standing[0]!.depth).toBeCloseTo(0.01, 6);
        // Os papéis trocados: a mesma profundidade, a normal contrária, o ponto na cápsula.
        const swapped = segmentPair(floor, lying, 0.02);
        expect(swapped).toHaveLength(2);
        for (const c of swapped) {
            expect(c.normal[1]).toBeCloseTo(-1, 9);
            expect(Math.abs(worldDistance(lying, c.point).dist)).toBeLessThan(1e-9);
        }
        const crossed = segmentPair(
            capsule(0.4, 0.1, [0, 0.19, 0], about([0, 0, 1], 90)),
            capsule(0.4, 0.1, [0, 0, 0], about([1, 0, 0], 90)),
            0.02,
        );
        expect(crossed).toHaveLength(1);
        expect(crossed[0]!.depth).toBeCloseTo(0.01, 9);
        const parallel = segmentPair(
            capsule(0.4, 0.1, [0.2, 0.19, 0], about([0, 0, 1], 90)),
            capsule(0.4, 0.1, [0, 0, 0], about([0, 0, 1], 90)),
            0.02,
        );
        expect(parallel).toHaveLength(2);
        for (const c of parallel) expect(c.depth).toBeCloseTo(0.01, 9);
        // Em poses quaisquer contra convexos: a profundidade é a separação.
        const r = random(31);
        for (let i = 0; i < 16; i++) {
            const a = capsule(0.3, 0.1, [0.5 + 0.2 * r(), 0.2 * r(), 0.1 * r()], spin(r));
            const b = [
                box([0.3, 0.2, 0.25], [0, 0, 0], spin(r)),
                cylinder(0.3, 0.2, [0, 0, 0], spin(r)),
                prism([0, 0, 0], spin(r)),
            ][i % 3]!;
            const contacts = segmentPair(a, b, 0.01);
            expect(
                Math.abs(Math.max(...contacts.map((c) => c.depth)) + separation(a, b)),
            ).toBeLessThan(5e-4);
        }
    });

    it('convexos: o cilindro em pé numa caixa tem quatro contatos na borda da tampa; o cone deitado, dois', () => {
        const floor = box([1, 0.5, 1], [0, -0.5, 0]);
        const upright = convexPair(cylinder(0.3, 0.25, [0, 0.29, 0]), floor, 0.05);
        expect(upright.length).toBeGreaterThanOrEqual(4);
        for (const c of upright) {
            expect(c.normal[1]).toBeCloseTo(1, 6);
            expect(c.depth).toBeCloseTo(0.01, 4);
        }
        // Os pontos na borda cercam o centro (a tampa fica apoiada).
        const xs = upright.map((c) => c.point[0]);
        const zs = upright.map((c) => c.point[2]);
        expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.3);
        expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(0.3);
        // O cone deitado de lado: a geratriz encosta no chão (o vértice e um ponto da base).
        const slant = Math.atan2(0.3, 0.8);
        const lying = cone(0.4, 0.3, [0, 0, 0], about([0, 0, 1], 90 + (slant * 180) / Math.PI));
        const lowest = Math.min(...DIRS.map((n) => dot([0, 1, 0], worldSupport(lying, n))));
        const placed: PlacedShape = { ...lying, position: [0, -lowest - 0.01, 0] };
        const side = convexPair(placed, floor, 0.05);
        expect(side.length).toBeGreaterThanOrEqual(2);
        for (const c of side) expect(c.normal[1]).toBeCloseTo(1, 3);
        // Afastados além da margem, nenhum.
        expect(convexPair(cylinder(0.3, 0.25, [0, 0.5, 0]), floor, 0.05)).toHaveLength(0);
    });

    it('convexos em poses quaisquer: a profundidade do contato mais fundo é a separação, com e sem penetração', () => {
        const r = random(77);
        let touching = 0;
        for (let i = 0; i < 30; i++) {
            const a = [
                cylinder(0.3, 0.2, [0, 0, 0], spin(r)),
                cone(0.3, 0.25, [0, 0, 0], spin(r)),
                box([0.25, 0.2, 0.3], [0, 0, 0], spin(r), 0.05),
                prism([0, 0, 0], spin(r), 0.03),
            ][i % 4]!;
            const b = [
                box([0.3, 0.25, 0.2], [0.45 + 0.25 * r(), 0.1 * r(), 0.1 * r()], spin(r)),
                cylinder(0.25, 0.2, [0.4 + 0.3 * r(), 0.1, 0], spin(r)),
            ][i % 2]!;
            const want = separation(a, b);
            const contacts = convexPair(a, b, 0.05);
            if (want > 0.05) {
                expect(contacts).toHaveLength(0);
                continue;
            }
            touching++;
            expect(contacts.length).toBeGreaterThan(0);
            expect(contacts.length).toBeLessThanOrEqual(4);
            expect(Math.abs(Math.max(...contacts.map((c) => c.depth)) + want)).toBeLessThan(4e-3);
        }
        expect(touching).toBeGreaterThan(8);
    });

    it('plano: a caixa de face tem quatro contatos, a cápsula deitada dois, a esfera um, o cilindro em pé quatro', () => {
        const up: Vec3 = [0, 1, 0];
        const flat = planePair(
            box([0.3, 0.2, 0.25], [0, 0.19, 0], about([0, 1, 0], 30)),
            up,
            0,
            0.05,
        );
        expect(flat).toHaveLength(4);
        for (const c of flat) {
            expect(c.depth).toBeCloseTo(0.01, 9);
            expect(c.point[1]).toBeCloseTo(0, 9);
        }
        expect(planePair(sphere(0.2, [0, 0.19, 0]), up, 0, 0.05)).toHaveLength(1);
        expect(
            planePair(capsule(0.3, 0.1, [0, 0.09, 0], about([0, 0, 1], 90)), up, 0, 0.05),
        ).toHaveLength(2);
        expect(planePair(cylinder(0.3, 0.2, [0, 0.29, 0]), up, 0, 0.05)).toHaveLength(4);
        // De canto: um contato; longe: nenhum.
        const corner = planePair(
            box([0.3, 0.3, 0.3], [0, 0.5, 0], about([-1, 0, 1], 54.7356)),
            up,
            0,
            0.03,
        );
        expect(corner).toHaveLength(1);
        expect(planePair(box([0.3, 0.3, 0.3], [0, 2, 0]), up, 0, 0.05)).toHaveLength(0);
    });

    it('qualquer par: a normal é unitária, o ponto fica na superfície de B e o par trocado dá a normal contrária', () => {
        const shapes = [
            sphere(0.25, [0, 0, 0]),
            capsule(0.25, 0.12, [0, 0, 0], about([1, 0, 0], 30)),
            box([0.25, 0.2, 0.3], [0, 0, 0], about([0, 1, 1], 25)),
            box([0.2, 0.2, 0.2], [0, 0, 0], about([1, 0, 1], 40), 0.06),
            cylinder(0.25, 0.2, [0, 0, 0], about([0, 0, 1], 35)),
            cone(0.3, 0.25, [0, 0, 0], about([1, 0, 0], -20)),
            prism([0, 0, 0], about([0, 1, 0], 15)),
        ];
        for (const [i, base] of shapes.entries())
            for (const [j, other] of shapes.entries()) {
                const a: PlacedShape = { ...base, position: [0.02 * i, 0.42, 0.03 * j] };
                const b = other;
                const want = separation(a, b);
                const contacts = shapePair(a, b, 0.3);
                if (want > 0.3) continue;
                expect(contacts.length, `${a.kind} × ${b.kind}`).toBeGreaterThan(0);
                const deepest = Math.max(...contacts.map((c) => c.depth));
                expect(Math.abs(deepest + want), `${a.kind} × ${b.kind}`).toBeLessThan(6e-3);
                for (const c of contacts) expect(Math.hypot(...c.normal)).toBeCloseTo(1, 6);
                // O contato mais fundo com os papéis trocados: a mesma profundidade, a normal contrária.
                const back = shapePair(b, a, 0.3);
                expect(
                    Math.abs(Math.max(...back.map((c) => c.depth)) - deepest),
                    `${a.kind} × ${b.kind}`,
                ).toBeLessThan(6e-3);
                const top = contacts.find((c) => c.depth === deepest)!;
                const mirrored = back.reduce((best, c) => (c.depth > best.depth ? c : best));
                expect(dot(top.normal, mirrored.normal), `${a.kind} × ${b.kind}`).toBeLessThan(
                    -0.9,
                );
            }
    });
});
