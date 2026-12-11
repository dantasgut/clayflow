/**
 * P7: a reação dos solvers de partículas nos corpos rígidos — o registro por corpo, o descritor no `RigidBody` e o que
 * o estágio que a aplica declara à ordem do quadro.
 */
import { describe, expect, it } from 'vitest';
import { RigidBody } from '../bodies/RigidBody';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { RigidReactionFlow } from '../flows/RigidReactionFlow';
import collisionSet from '../../gpu/wgsl/math/contact_reaction.wgsl?raw';
import reactionKernel from '../../gpu/wgsl/kernels/rb_reaction_main.wgsl?raw';

const constant = (source: string, name: string): string =>
    new RegExp(`const ${name}: \\w+ = ([0-9.]+)u?;`).exec(source)![1]!;

describe('a reação nos corpos rígidos (P7)', () => {
    it('o registro tem 12 palavras por corpo: o impulso, o impulso angular e a massa que toca, por eixo', () => {
        expect([...RigidReactionSchema.fields.keys()]).toEqual(['linear', 'angular', 'touching']);
        expect(RigidReactionSchema.stride).toBe(48);
    });

    it('quem soma e quem aplica usam a mesma escala e o mesmo tamanho de registro', () => {
        expect(constant(collisionSet, 'CONTACT_REACTION_SCALE')).toBe(
            constant(reactionKernel, 'RB_REACTION_SCALE'),
        );
        const stride = constant(collisionSet, 'CONTACT_REACTION_STRIDE');
        expect(stride).toBe(constant(reactionKernel, 'RB_REACTION_STRIDE'));
        expect(Number(stride) * 4).toBe(RigidReactionSchema.stride);
    });

    it('o corpo rígido declara a soma no pool `RigidReaction`, escrita só pela GPU', () => {
        const d = new RigidBody({ shape: 'sphere', radius: 0.1, mass: 1 })
            .getDescriptors()
            .find((x) => x.id === 'reaction');
        expect(d).toMatchObject({
            role: 'storage-rw',
            schema: RigidReactionSchema,
            storage: 'pool',
            upload: 'never',
        });
    });

    it('o estágio escreve os corpos depois do solver rígido e as somas depois dos solvers de partículas', () => {
        const flow = new RigidReactionFlow();
        expect(flow.slots.bodies).toMatchObject({
            poolKey: LCPSchema.name,
            direction: { access: 'readWrite', after: ['LCPFlow'] },
        });
        expect(flow.slots.sums).toMatchObject({
            poolKey: RigidReactionSchema.name,
            direction: {
                access: 'readWrite',
                after: ['SPHFlow', 'PBFFlow', 'MPMFlow', 'XPBDFlow', 'FEMFlow'],
            },
        });
    });
});
