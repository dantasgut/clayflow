import { describe, expect, it } from 'vitest';
import type { SourceShape } from '../../../scene/reference/lightSource';
import { radianceAt, type PtObject, type PtOptions, type PtScene, type Vec3 } from '../pathTracer';

// A luz de área na referência (spec 042, T017): amostrada pela área na luz direta e vista por todo raio que a atinge,
// com oclusão pela geometria (G3), sem aparecer quando `visible: false` (G4) e sem contar duas vezes.

/** Painel 2 × 2 a 1 m de altura, emitindo para baixo. */
const PANEL: SourceShape = {
    shape: 'rect',
    center: [0, 1, 0],
    normal: [0, -1, 0],
    axis: [1, 0, 0],
    a: 1,
    b: 1,
};
const L: Vec3 = [3, 2, 1];
const FLOOR: PtObject = {
    id: 1,
    shape: { kind: 'quad', corner: [-50, 0, -50], u: [100, 0, 0], v: [0, 0, 100] },
    material: { albedo: [1, 1, 1] },
};
const opts = (samples: number, bounces = 0): PtOptions => ({
    width: 1,
    height: 1,
    samples,
    bounces,
});
const lit = (objects: readonly PtObject[], visible = true): PtScene => ({
    objects,
    lights: [{ kind: 'area', source: PANEL, radiance: L, visible }],
});

describe('traçador de referência — a luz de área (spec 042, T017)', () => {
    it('amostrada pela área: o plano de Lambert sob o painel recebe a luminância pelo fator de forma', () => {
        // Quadrado 2 × 2 a altura 1 sobre o ponto: o fator de forma por quatro quadrantes de canto (X = Y = 1).
        const quadrant = (1 / (2 * Math.PI)) * 2 * (1 / Math.sqrt(2)) * Math.atan(1 / Math.sqrt(2));
        const formFactor = 4 * quadrant;
        const l = radianceAt(lit([FLOOR]), [0.5, 0.5, 0], [-1, -1, 0], opts(40000));
        for (let c = 0; c < 3; c++)
            expect(Math.abs(l[c]! / (formFactor * L[c]!) - 1)).toBeLessThan(0.01);
    });

    it('a mesma luz que o quadrilátero emissor de mesma forma e luminância', () => {
        const emitter: PtObject = {
            id: 0,
            shape: { kind: 'quad', corner: [-1, 1, -1], u: [2, 0, 0], v: [0, 0, 2] },
            material: { albedo: [0, 0, 0], emission: L },
        };
        const byLight = radianceAt(lit([FLOOR]), [0.5, 0.5, 0.3], [-1, -1, 0], opts(40000));
        const byEmitter = radianceAt(
            { objects: [emitter, FLOOR] },
            [0.5, 0.5, 0.3],
            [-1, -1, 0],
            opts(40000),
        );
        for (let c = 0; c < 3; c++)
            expect(Math.abs(byLight[c]! / byEmitter[c]! - 1)).toBeLessThan(0.015);
    });

    it('vista por raio: a luminância pelo lado que emite, nada por trás', () => {
        expect(radianceAt(lit([]), [0.2, 0, 0.1], [0, 1, 0], opts(1))).toEqual(L);
        expect(radianceAt(lit([]), [0.2, 2, 0.1], [0, -1, 0], opts(1))).toEqual([0, 0, 0]);
        // Fora do retângulo: o raio passa ao lado.
        expect(radianceAt(lit([]), [1.5, 0, 0], [0, 1, 0], opts(1))).toEqual([0, 0, 0]);
    });

    it('`visible: false` ilumina e não aparece em raios', () => {
        expect(radianceAt(lit([], false), [0, 0, 0], [0, 1, 0], opts(1))).toEqual([0, 0, 0]);
        const shown = radianceAt(lit([FLOOR]), [0.5, 0.5, 0], [-1, -1, 0], opts(2000));
        const hidden = radianceAt(lit([FLOOR], false), [0.5, 0.5, 0], [-1, -1, 0], opts(2000));
        expect(hidden).toEqual(shown);
        expect(hidden[0]).toBeGreaterThan(0);
    });

    it('a geometria tapa a fonte vista, e a fonte não tapa a geometria', () => {
        const blocker: PtObject = {
            id: 2,
            shape: { kind: 'box', min: [-2, 0.4, -2], max: [2, 0.6, 2] },
            material: { albedo: [0, 0, 0] },
        };
        expect(radianceAt(lit([blocker]), [0, 0, 0], [0, 1, 0], opts(1))).toEqual([0, 0, 0]);
        // O teto emissor acima do painel continua visto de cima do painel (o painel não é geometria).
        const ceiling: PtObject = {
            id: 3,
            shape: { kind: 'quad', corner: [-5, -1, -5], u: [10, 0, 0], v: [0, 0, 10] },
            material: { albedo: [0, 0, 0], emission: [7, 7, 7] },
        };
        expect(radianceAt(lit([ceiling]), [0, 2, 0], [0, -1, 0], opts(1))).toEqual([7, 7, 7]);
    });

    it('pelo espelho: a luminância pelo refletor', () => {
        const mirror: PtObject = {
            ...FLOOR,
            material: { albedo: [0, 0, 0], mirror: [0.9, 0.8, 0.7] },
        };
        // O espelho conta como um rebatimento do caminho, a não ser pelas reflexões livres (`mirrors`).
        expect(radianceAt(lit([mirror]), [0.3, 0.5, 0], [0, -1, 0], opts(1))).toEqual([0, 0, 0]);
        const free = radianceAt(lit([mirror]), [0.3, 0.5, 0], [0, -1, 0], {
            ...opts(1),
            mirrors: 1,
        });
        expect(free[0]).toBeCloseTo(0.9 * L[0], 12);
        const l = radianceAt(lit([mirror]), [0.3, 0.5, 0], [0, -1, 0], opts(1, 1));
        expect(l[0]).toBeCloseTo(0.9 * L[0], 12);
        expect(l[1]).toBeCloseTo(0.8 * L[1], 12);
        expect(l[2]).toBeCloseTo(0.7 * L[2], 12);
    });

    it('pelo vidro: a luminância pela transmissão da placa, (1 − R) / (1 + R) na incidência normal', () => {
        const glass: PtObject = {
            id: 4,
            shape: { kind: 'box', min: [-3, 0.4, -3], max: [3, 0.6, 3] },
            material: { albedo: [0, 0, 0], dielectric: { ior: 1.5 } },
        };
        const r = ((1.5 - 1) / (1.5 + 1)) ** 2;
        const l = radianceAt(lit([glass]), [0, 0, 0], [0, 1, 0], opts(40000));
        for (let c = 0; c < 3; c++)
            expect(Math.abs(l[c]! / (((1 - r) / (1 + r)) * L[c]!) - 1)).toBeLessThan(0.015);
    });

    it('luz de foco: a candela do eixo pelo inverso do quadrado, com a transição t² entre os cones', () => {
        const spot = (innerCone: number, outerCone: number): PtScene => ({
            objects: [FLOOR],
            lights: [
                {
                    kind: 'spot',
                    position: [0, 2, 0],
                    direction: [0, -1, 0],
                    intensity: [100, 100, 100],
                    innerCone,
                    outerCone,
                },
            ],
        });
        // No eixo (o ponto sob a luz, a 2 m): albedo/π · I / d².
        const axis = radianceAt(spot(0.3, 0.5), [0.5, 0.5, 0], [-1, -1, 0], opts(1));
        expect(axis[0]).toBeCloseTo((1 / Math.PI) * (100 / 4), 9);
        // A 0,4 rad do eixo, entre os cones de 0,3 e 0,5: t = (cos 0,4 − cos 0,5) / (cos 0,3 − cos 0,5).
        const x = 2 * Math.tan(0.4);
        const d2 = 4 + x * x;
        const t = (Math.cos(0.4) - Math.cos(0.5)) / (Math.cos(0.3) - Math.cos(0.5));
        const mid = radianceAt(spot(0.3, 0.5), [x + 0.5, 0.5, 0], [-1, -1, 0], opts(1));
        expect(mid[0]).toBeCloseTo((1 / Math.PI) * (100 / d2) * Math.cos(0.4) * t * t, 9);
        // Fora do cone externo: nada.
        const out = radianceAt(
            spot(0.3, 0.5),
            [2 * Math.tan(0.6) + 0.5, 0.5, 0],
            [-1, -1, 0],
            opts(1),
        );
        expect(out[0]).toBe(0);
    });

    it('sem contar duas vezes: o rebatimento difuso que atinge a fonte não soma a luminância de novo', () => {
        // Só o chão e o painel: com um rebatimento, o raio rebatido ou escapa ou atinge o painel, já amostrado.
        const direct = radianceAt(lit([FLOOR]), [0.5, 0.5, 0], [-1, -1, 0], opts(2000, 0));
        const bounced = radianceAt(lit([FLOOR]), [0.5, 0.5, 0], [-1, -1, 0], opts(2000, 1));
        for (let c = 0; c < 3; c++) expect(bounced[c]).toBeCloseTo(direct[c]!, 12);
    });

    it('a esfera emissora amostrada pela área (as partículas que emitem luz, spec 047, T071): L · (r/d)² no plano de Lambert', () => {
        // Uma esfera de 5 cm a 1 m do ponto, na vertical dele: a irradiância é L · π · (r/d)², e o plano devolve 1/π dela.
        const ember = (center: Vec3): PtObject => ({
            id: 9,
            shape: { kind: 'sphere', center, radius: 0.05 },
            material: { albedo: [0, 0, 0], emission: L, sampledEmission: true },
        });
        const one = radianceAt(
            { objects: [ember([0, 1, 0]), FLOOR] },
            [0.5, 0.5, 0],
            [-1, -1, 0],
            opts(40000),
        );
        for (let c = 0; c < 3; c++)
            expect(Math.abs(one[c]! / (L[c]! * 0.05 ** 2) - 1)).toBeLessThan(0.02);
        // Duas brasas à mesma distância, uma delas a 60° da normal (o cosseno ½): 1,5 × a luz de uma.
        const two = radianceAt(
            { objects: [ember([0, 1, 0]), ember([Math.sqrt(3) / 2, 0.5, 0]), FLOOR] },
            [0.5, 0.5, 0],
            [-1, -1, 0],
            opts(40000),
        );
        for (let c = 0; c < 3; c++)
            expect(Math.abs(two[c]! / (1.5 * one[c]!) - 1)).toBeLessThan(0.03);
        // Uma placa entre a brasa e o ponto tapa a luz dela.
        const shade: PtObject = {
            id: 2,
            shape: { kind: 'quad', corner: [-0.3, 0.5, -0.3], u: [0.6, 0, 0], v: [0, 0, 0.6] },
            material: { albedo: [0, 0, 0] },
        };
        const hidden = radianceAt(
            { objects: [ember([0, 1, 0]), shade, FLOOR] },
            [0.5, 0.5, 0],
            [-1, -1, 0],
            opts(2000),
        );
        expect(hidden).toEqual([0, 0, 0]);
    });
});
