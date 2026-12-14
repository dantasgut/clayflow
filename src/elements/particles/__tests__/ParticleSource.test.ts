/** A fonte de partículas (spec 047, T006) e os nomes aceitos do emissor. */
import { describe, expect, it } from 'vitest';
import { ComputeParticleEmitter } from '../ComputeParticleEmitter';
import { EffectParticleSchema, ParticleSourceRecordSchema } from '../EmitterSchemas';
import { ParticleEmitter } from '../ParticleEmitter';
import { ParticleSource } from '../ParticleSource';
import { ParticleSystem } from '../ParticleSystem';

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
