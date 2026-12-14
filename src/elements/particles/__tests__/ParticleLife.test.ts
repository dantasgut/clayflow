/** A vida das partículas (spec 047, T003): o esquema por pool, o dado da criação e o descritor no slot das partículas. */
import { describe, expect, it } from 'vitest';
import {
    PARTICLE_LIFE_FLAG,
    particleLifeData,
    particleLifeDescriptor,
    particleLifeSchema,
} from '../ParticleLife';
import { FluidBody } from '../../physics/bodies/FluidBody';
import { PBFSchema, SPHSchema } from '../../physics/bodies/schemas';

describe('a vida das partículas (spec 047, T003)', () => {
    it('um esquema por pool de partícula, o mesmo a cada pedido', () => {
        expect(particleLifeSchema(SPHSchema).name).toBe('SPHSchemaLife');
        expect(particleLifeSchema(SPHSchema)).toBe(particleLifeSchema(SPHSchema));
        expect(particleLifeSchema(PBFSchema)).not.toBe(particleLifeSchema(SPHSchema));
        expect([...particleLifeSchema(SPHSchema).fields.keys()]).toEqual([
            'age',
            'duration',
            'seed',
            'flags',
        ]);
    });

    it('o corpo criado inteiro nasce vivo, com idade zero, sem fim e uma semente por partícula', () => {
        const d = particleLifeData(4, 7);
        expect(Array.from(d.flags!)).toEqual(new Array(4).fill(PARTICLE_LIFE_FLAG.alive));
        expect(Array.from(d.age!)).toEqual([0, 0, 0, 0]);
        expect(Array.from(d.duration!)).toEqual([0, 0, 0, 0]);
        expect(new Set(Array.from(d.seed!)).size).toBe(4);
    });

    it('o fluido declara a vida no slot das partículas', () => {
        const fluid = new FluidBody({ solver: 'PBF', position: [0, 0, 0, 0.1, 0, 0] });
        const life = fluid.getDescriptors().find((d) => d.id === 'life');
        expect(life).toEqual(particleLifeDescriptor(PBFSchema, 2));
        expect((fluid.data as { life?: { flags: ArrayLike<number> } }).life?.flags.length).toBe(2);
    });
});
