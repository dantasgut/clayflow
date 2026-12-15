/** A fonte de partículas (spec 047, T006) e os nomes aceitos do emissor. */
import { describe, expect, it } from 'vitest';
import { ComputeParticleEmitter } from '../ComputeParticleEmitter';
import { EffectParticleSchema, ParticleSourceRecordSchema } from '../EmitterSchemas';
import { ParticleEmitter } from '../ParticleEmitter';
import { ParticleSource } from '../ParticleSource';
import { ParticleSystem } from '../ParticleSystem';
import { FluidBody } from '../../physics/bodies/FluidBody';

describe('ParticleSource (spec 047, T006)', () => {
    it('o registro aponta o anel do sistema alvo pela C2; os padrões da taxa, da vida e da semente', () => {
        const target = new ParticleSystem({ capacity: 16 });
        const src = new ParticleSource({ target });
        expect(src.target).toBe(target);
        expect(src.data).toMatchObject({ rate: 100, lifetime: 2, seed: 1, shape: undefined });
        expect(src.data.record.ring).toEqual([{ body: target, index: 0 }]);
        expect(src.getDescriptors()).toEqual([
            expect.objectContaining({
                id: 'record',
                schema: ParticleSourceRecordSchema,
                count: 1,
                slotRefs: { ring: 'ref:ring' },
            }),
        ]);
    });

    it('várias fontes no mesmo sistema', () => {
        const target = new ParticleSystem({ capacity: 16 });
        const a = new ParticleSource({ target, rate: 10 });
        const b = new ParticleSource({ target, rate: 20 });
        expect(a.target).toBe(b.target);
    });

    it('a rajada (spec 047, T026): quantas e quando, validadas', () => {
        const target = new ParticleSystem({ capacity: 16 });
        expect(new ParticleSource({ target, burst: { count: 5, at: 0.5 } }).data.burst).toEqual({
            count: 5,
            at: 0.5,
        });
        expect(() => new ParticleSource({ target, burst: { count: 0, at: 1 } })).toThrow(/count/);
        expect(() => new ParticleSource({ target, burst: { count: 2, at: -1 } })).toThrow(/at/);
    });

    it('a torneira (spec 047, T027): o alvo fluido precisa de reserva, e a reserva tem o anel dela', () => {
        const pos = [0, 0, 0, 0.1, 0, 0];
        expect(() => new ParticleSource({ target: new FluidBody({ position: pos }) })).toThrow(
            /reserva/,
        );
        const water = new FluidBody({ position: pos, capacity: 6 });
        expect(water.reserve).toBe(4);
        expect(water.count).toBe(6);
        const ring = water.getDescriptors().find((d) => d.id === 'ring');
        expect(ring).toMatchObject({ count: 1, slotRefs: { first: 'self:body' } });
        expect(water.data.ring).toMatchObject({ offset: [2], capacity: [4], policy: [1] });
        // A reserva começa retirada e estacionada.
        expect(Array.from(water.data.life!.flags!)).toEqual([1, 1, 2, 2, 2, 2]);
        expect(new ParticleSource({ target: water }).target).toBe(water);
    });

    it('os nomes aceitos: o emissor é uma fonte com o sistema implícito na mesma entidade', () => {
        const e = new ComputeParticleEmitter({ maxParticles: 64, rate: 5 });
        expect(e).toBeInstanceOf(ParticleEmitter);
        expect(e).toBeInstanceOf(ParticleSource);
        expect(e.target).toBe(e.system);
        expect(e.system.count).toBe(64);
        expect(e.data.maxParticles).toBe(64);
        expect(e.attached).toContain(e.system);
        expect(ComputeParticleEmitter.schema).toBe(EffectParticleSchema);
        expect(new ComputeParticleEmitter().system.count).toBe(1024);
    });
});
