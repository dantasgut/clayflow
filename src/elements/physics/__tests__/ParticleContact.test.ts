/**
 * P7: o contato entre partículas de solvers diferentes — os pools que entram, o que o estágio declara à ordem do quadro
 * e os registros dos parâmetros.
 */
import { describe, expect, it } from 'vitest';
import {
    FEMSchema,
    MPMFluidSchema,
    MPMSoftSchema,
    PBFSchema,
    SPHSchema,
    XPBDSoftSchema,
} from '../bodies/schemas';
import {
    PARTICLE_CONTACT_KINDS,
    ParticleContactKindSchema,
    ParticleContactRangesSchema,
    ParticleContactRoundSchema,
} from '../coupling/shaders';
import { ParticleContactFlow } from '../coupling/ParticleContactFlow';
import kernel from '../../gpu/wgsl/kernels/particle_contact.wgsl?raw';
import { renderScene } from '../../../presentation/flows/__tests__/helpers/renderHarness';

describe('o contato entre partículas de solvers diferentes (P7)', () => {
    it('cada pool de partículas é escrito depois do solver dele e da torneira, e todos são opcionais', async () => {
        const s = await renderScene();
        const flow = new ParticleContactFlow({
            core: s.core,
            world: s.scene.world,
            resources: s.scene.resourceSystem,
            events: s.scene.events,
        } as never);
        const pools = {
            sph: [SPHSchema, 'SPHFlow'],
            pbf: [PBFSchema, 'PBFFlow'],
            mpmFluid: [MPMFluidSchema, 'MPMFlow'],
            mpmSoft: [MPMSoftSchema, 'MPMFlow'],
            xpbd: [XPBDSoftSchema, 'XPBDFlow'],
            fem: [FEMSchema, 'FEMFlow'],
        } as const;
        for (const [id, [schema, solver]] of Object.entries(pools)) {
            expect(flow.slots[id as keyof typeof pools]).toMatchObject({
                kind: 'pool',
                poolKey: schema.name,
                optional: true,
                // Depois do solver e da torneira (spec 047, T027: ela faz nascer antes, no mesmo passo).
                direction: { access: 'readWrite', after: [solver, 'FluidSourceFlow'] },
            });
        }
        expect(Object.keys(pools).length).toBeLessThanOrEqual(PARTICLE_CONTACT_KINDS);
    });

    it('todos os registros de partículas têm a posição no começo e a velocidade num campo `vel`', () => {
        for (const schema of [
            SPHSchema,
            PBFSchema,
            MPMFluidSchema,
            MPMSoftSchema,
            XPBDSoftSchema,
            FEMSchema,
        ]) {
            expect(schema.offsetOf('pos')).toBe(0);
            expect(schema.offsetOf('vel') % 4).toBe(0);
            expect(schema.stride % 4).toBe(0);
        }
        // O corpo mole guarda o raio de contato de cada partícula em `pred.w`.
        for (const schema of [XPBDSoftSchema, FEMSchema])
            expect(schema.fields.has('pred')).toBe(true);
    });

    it('os parâmetros: um registro de 48 bytes por pool (com a palavra do registro do corpo) e os inícios de até 8 pools', () => {
        expect(ParticleContactKindSchema.stride).toBe(48);
        // O registro do corpo de cada partícula (`block.w`, spec 045): por ele a massa vem do material do corpo.
        expect(ParticleContactKindSchema.fields.has('body_at')).toBe(true);
        for (const schema of [SPHSchema, PBFSchema, MPMFluidSchema, MPMSoftSchema])
            expect(schema.offsetOf('block') % 4).toBe(0);
        expect([...ParticleContactRangesSchema.fields.keys()]).toEqual([
            'base',
            'total',
            'table_mask',
            'cell_size',
            '_pad',
        ]);
        // A rodada (spec 045, T051b): quantas no quadro e se os solvers avançam entre elas, uma região por número.
        expect([...ParticleContactRoundSchema.fields.keys()]).toEqual([
            'slots',
            'interleaved',
            '_pad0',
            '_pad1',
        ]);
        expect(/const CONTACT_KINDS: u32 = (\d+)u;/.exec(kernel)![1]).toBe(
            String(PARTICLE_CONTACT_KINDS),
        );
    });
});
