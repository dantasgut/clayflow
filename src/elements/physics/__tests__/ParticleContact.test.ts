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
    particleContactPoolFor,
} from '../coupling/shaders';
import { ParticleContactFlow } from '../coupling/ParticleContactFlow';
import kernel from '../../gpu/wgsl/math/particle_contact_kinds.wgsl?raw';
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
                direction: {
                    access: 'readWrite',
                    after: [solver, 'FluidSourceFlow', 'WaterCouplingFlow'],
                },
            });
        }
        expect(Object.keys(pools).length).toBeLessThanOrEqual(PARTICLE_CONTACT_KINDS);
    });

    it('cada pool é lido pelo registro gerado dele: pos, vel e block; o corpo mole com o raio em `radius` (C3, C4)', () => {
        for (const schema of [
            SPHSchema,
            PBFSchema,
            MPMFluidSchema,
            MPMSoftSchema,
            XPBDSoftSchema,
            FEMSchema,
        ]) {
            for (const field of ['pos', 'vel', 'block'])
                expect(schema.fields.has(field)).toBe(true);
            const soft = schema === XPBDSoftSchema || schema === FEMSchema;
            const { shader } = particleContactPoolFor({ schema, soft });
            expect(shader.source).toContain('contact_pool[i].pos.xyz');
            expect(shader.source).toContain(
                soft ? 'contact_pool[i].radius' : 'contact_kind.radius',
            );
        }
        for (const schema of [XPBDSoftSchema, FEMSchema])
            expect(schema.fields.has('radius')).toBe(true);
    });

    it('os parâmetros: um registro de 16 bytes por pool (lido pelo registro gerado, C4) e os inícios de até 8 pools', () => {
        expect(ParticleContactKindSchema.stride).toBe(16);
        // Nada de palavras: o pool é lido pelo registro gerado do esquema dele (`particleContactPoolFor`).
        expect([...ParticleContactKindSchema.fields.keys()]).toEqual([
            'count',
            'base',
            'radius',
            'by_velocity',
        ]);
        expect([...ParticleContactRangesSchema.fields.keys()]).toEqual([
            'base',
            'total',
            'table_mask',
            'cell_size',
            'pressure_h',
            'characters',
            '_pad0',
            '_pad1',
            '_pad2',
            'anchor',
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
