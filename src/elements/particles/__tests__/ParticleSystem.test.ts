/** O sistema de partículas (spec 047, T005): o pool, a vida, o anel e a política do anel cheio. */
import { describe, expect, it } from 'vitest';
import { DiffuseParticleSchema } from '../DiffuseSchemas';
import {
    EffectParticleSchema,
    PARTICLE_RING_FLAG,
    PARTICLE_RING_POLICY,
    ParticleRingSchema,
} from '../EmitterSchemas';
import { particleLifeSchema } from '../ParticleLife';
import { ParticleSystem } from '../ParticleSystem';

describe('ParticleSystem (spec 047, T005)', () => {
    it('as partículas, a vida e o anel em pool, a vida zerada (o sistema nasce vazio)', () => {
        const s = new ParticleSystem({ capacity: 500 });
        const [body, life, ring] = s.getDescriptors();
        expect(body).toMatchObject({
            id: 'body',
            schema: EffectParticleSchema,
            storage: 'pool',
            count: 500,
            slotRefs: { 'block.w': 'self:ring' },
        });
        expect(life).toMatchObject({
            id: 'life',
            schema: particleLifeSchema(EffectParticleSchema),
            upload: 'never',
            count: 500,
        });
        expect(ring).toMatchObject({
            id: 'ring',
            schema: ParticleRingSchema,
            count: 1,
            slotRefs: { first: 'self:body' },
        });
    });

    it("o anel começa na cabeça 0, com a política e a colisão; 'oldest' e colisão por padrão", () => {
        const a = new ParticleSystem({ capacity: 8 });
        expect(a.policy).toBe('oldest');
        expect(a.data.ring).toMatchObject({
            capacity: [8],
            policy: [PARTICLE_RING_POLICY.oldest],
            head: [0],
            flags: [PARTICLE_RING_FLAG.collides],
        });
        const b = new ParticleSystem({ capacity: 8, whenFull: 'wait', collision: false });
        expect(b.data.ring).toMatchObject({ policy: [PARTICLE_RING_POLICY.wait], flags: [0] });
    });

    it('a política desconhecida e a capacidade inválida são recusadas', () => {
        expect(() => new ParticleSystem({ capacity: 8, whenFull: 'never' as never })).toThrow(
            /whenFull/,
        );
        expect(() => new ParticleSystem({ capacity: 0 })).toThrow(/ao menos uma/);
    });

    it('o esquema de outro estágio (as secundárias) sem bloco: sem a referência do anel na partícula', () => {
        const s = new ParticleSystem({ capacity: 4 }, DiffuseParticleSchema);
        expect(s.getDescriptors()[0]).not.toHaveProperty('slotRefs');
        expect(s.getDescriptors()[1]).toMatchObject({
            schema: particleLifeSchema(DiffuseParticleSchema),
        });
    });
});
