/**
 * P7: a reação dos solvers de partículas nos corpos rígidos — o registro por corpo, o descritor no `RigidBody` e o que
 * o estágio que a aplica declara à ordem do quadro.
 */
import { describe, expect, it } from 'vitest';
import { RigidBody } from '../bodies/RigidBody';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { REACTION_STRIDE, RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { RigidReactionFlow } from '../flows/RigidReactionFlow';
import collisionSet from '../../gpu/wgsl/math/contact_reaction.wgsl?raw';
import reactionKernel from '../../gpu/wgsl/kernels/rb_reaction_main.wgsl?raw';

describe('a reação nos corpos rígidos (P7)', () => {
    it('o registro tem 16 palavras por corpo: o impulso, o angular, a massa que toca e a velocidade de saída', () => {
        expect([...RigidReactionSchema.fields.keys()]).toEqual([
            'linear',
            'angular',
            'touching',
            'start',
        ]);
        expect(RigidReactionSchema.stride).toBe(64);
    });

    it('a massa que toca entra como massa adicionada no impulso do quadro inteiro, não só no das partículas (C9)', () => {
        // O impulso do solver rígido vem da velocidade guardada no fim do quadro anterior, só no quadro seguinte.
        expect(reactionKernel).toMatch(/max\(vec3f\(mass\), 0\.5 \* touching\.xyz\)/);
        expect(reactionKernel).toMatch(/\(rigid \+ linear\.xyz\) \/ moved - rigid \* inv_mass/);
        expect(reactionKernel).toMatch(/== time\.frame/);
        expect(reactionKernel).toMatch(/time\.frame \+ 1u/);
    });

    it('quem soma e quem aplica usam as mesmas constantes, e o registro sai do esquema', () => {
        expect(REACTION_STRIDE.value * 4).toBe(RigidReactionSchema.stride);
        for (const source of [collisionSet, reactionKernel]) {
            expect(source).not.toMatch(/const \w*REACTION_(SCALE|STRIDE)/);
            expect(source).toMatch(/REACTION_SCALE/);
        }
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
                // Com o estágio dos corpos na água ampla (spec 050): o empuxo e o arrasto entram nas mesmas somas.
                after: [
                    'SPHFlow',
                    'PBFFlow',
                    'MPMFlow',
                    'XPBDFlow',
                    'FEMFlow',
                    'SpatialQueryFlow',
                    'WaterBodyFlow',
                ],
            },
        });
    });
});
