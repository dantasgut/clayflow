/**
 * As formas de emissão (spec 047, T022–T025, T031): o que cada uma manda à GPU (o tipo e os vetores lidos por
 * `emit_fn_ready.wgsl` e pelos programas da malha, do evento e do subemissor) e o sorteio da CPU da caixa contra a conta
 * em 64 bits.
 */
import { describe, expect, it } from 'vitest';
import { MeshGeometry } from '../../../geometry/MeshGeometry';
import { ParticleSystem } from '../../ParticleSystem';
import { BoxEmitterShape } from '../BoxEmitterShape';
import { EventEmitterShape } from '../EventEmitterShape';
import { MeshEmitterShape } from '../MeshEmitterShape';
import { ParticleEmitterShape } from '../ParticleEmitterShape';

/** Um sorteio determinístico (xorshift) em [0, 1). */
function rng(seed: number): () => number {
    let x = seed >>> 0 || 1;
    return () => {
        x ^= x << 13;
        x >>>= 0;
        x ^= x >>> 17;
        x ^= x << 5;
        x >>>= 0;
        return x / 2 ** 32;
    };
}

describe('as formas de emissão (spec 047)', () => {
    it('a caixa: o ponto sorteado dentro dela (a conta em 64 bits), a velocidade fixa, e os vetores da GPU', () => {
        const box = new BoxEmitterShape([1, 2, 3], [0.5, 0.25, 1], [0, 0, 2]);
        const r = rng(7);
        for (let k = 0; k < 1000; k++) {
            const s = box.sample(r);
            expect(Math.abs(s.position[0] - 1)).toBeLessThanOrEqual(0.5);
            expect(Math.abs(s.position[1] - 2)).toBeLessThanOrEqual(0.25);
            expect(Math.abs(s.position[2] - 3)).toBeLessThanOrEqual(1);
            expect(s.velocity).toEqual([0, 0, 2]);
        }
        expect(box.gpu()).toEqual({
            kind: 3,
            a: [1, 2, 3],
            b: [0.5, 0.25, 1],
            c: [0, 0, 2],
            s: [0, 0],
        });
        expect(() => new BoxEmitterShape([0, 0, 0], [-1, 0, 0])).toThrow(/meia-extensão/);
    });

    it('o evento: o sistema de origem precisa de eventos; o espalhamento na GPU', () => {
        const from = new ParticleSystem({ capacity: 8, events: { capacity: 4 } });
        const shape = new EventEmitterShape(from, { perEvent: 3, inherit: 0.25, spread: 2 });
        expect(shape.gpu()).toEqual({ kind: 4, a: [0, 0, 0], b: [0, 0, 0], s: [2, 0] });
        expect(shape.perEvent).toBe(3);
        expect(() => new EventEmitterShape(new ParticleSystem({ capacity: 8 }))).toThrow(/events/);
        expect(() => new EventEmitterShape(from, { perEvent: 0 })).toThrow(/perEvent/);
    });

    it('o subemissor: a taxa por partícula, a herança e o espalhamento na GPU', () => {
        const from = new ParticleSystem({ capacity: 8 });
        const shape = new ParticleEmitterShape(from, { rate: 30, inherit: 0.5, spread: 1 });
        expect(shape.gpu()).toEqual({ kind: 5, a: [0.5, 0, 0], b: [0, 0, 0], s: [30, 1] });
        expect(() => new ParticleEmitterShape(from, { rate: -1 })).toThrow(/rate/);
    });

    it('a malha: a velocidade pela normal na GPU; a malha precisa de triângulos', () => {
        const mesh = new MeshGeometry({
            positions: [0, 0, 0, 1, 0, 0, 0, 0, 1],
            indices: new Uint16Array([0, 2, 1]),
        });
        expect(new MeshEmitterShape(mesh, 1.5).gpu()).toEqual({
            kind: 6,
            a: [0, 0, 0],
            b: [0, 0, 0],
            s: [1.5, 0],
        });
        expect(() => new MeshEmitterShape(mesh, Number.NaN)).toThrow(/speed/);
    });
});
