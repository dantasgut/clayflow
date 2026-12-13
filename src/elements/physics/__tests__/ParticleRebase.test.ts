/**
 * A mudança das partículas para a âncora como fase comum (spec 045, R4): um programa só, com os parâmetros tirados do
 * esquema do corpo.
 */
import { describe, expect, it, vi } from 'vitest';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { workHarness } from '../../gpu/__tests__/helpers/workHarness';
import {
    FEMSchema,
    MPMFluidSchema,
    MPMSoftSchema,
    PBFSchema,
    SPHSchema,
    XPBDSoftSchema,
} from '../bodies/schemas';
import { ParticleRebase } from '../flows/ParticleRebase';
import {
    PARTICLE_REBASE,
    ParticleRebaseParamsSchema,
    particleRebase,
    particleRebaseResources,
} from '../shaders/rebase';
import kernel from '../../gpu/wgsl/kernels/particle_rebase.wgsl?raw';

function paramsOf(schema: StructSchema, count: number, anchor: number[]) {
    const h = workHarness();
    const rebase = new ParticleRebase(h.ctx, schema);
    rebase.write(count, anchor);
    const call = vi
        .mocked(h.core.write)
        .mock.calls.findLast((c) =>
            String((c[0] as { discriminator?: string }).discriminator).includes('rebase_params'),
        );
    const bytes = call![1] as Uint8Array;
    const u32 = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const at = (field: string): number => ParticleRebaseParamsSchema.offsetOf(field) / 4;
    return { h, rebase, u32, at };
}

describe('ParticleRebase', () => {
    it('os parâmetros saem do esquema: as palavras do registro, a do bloco e as dos campos de posição', () => {
        const cases: [StructSchema, string[]][] = [
            [SPHSchema, ['pos']],
            [PBFSchema, ['pos', 'posOld']],
            [MPMFluidSchema, ['pos']],
            [MPMSoftSchema, ['pos']],
            [XPBDSoftSchema, ['pos', 'pred']],
            [FEMSchema, ['pos', 'pred']],
        ];
        for (const [schema, fields] of cases) {
            const { u32, at } = paramsOf(schema, 7, [1, -2, 3]);
            expect(u32[at('count')], schema.name).toBe(7);
            expect(u32[at('stride')], schema.name).toBe(schema.stride / 4);
            expect(u32[at('block_at')], schema.name).toBe(schema.offsetOf('block') / 4);
            expect(u32[at('fields')], schema.name).toBe(fields.length);
            fields.forEach((f, k) =>
                expect(u32[at('at') + k], `${schema.name}.${f}`).toBe(schema.offsetOf(f) / 4),
            );
            const anchor = new Int32Array(u32.buffer, u32.byteOffset, 4);
            expect([...anchor.slice(at('anchor'), at('anchor') + 3)]).toEqual([1, -2, 3]);
        }
    });

    it('escreve só quando a contagem ou a âncora mudam', () => {
        const { h, rebase } = paramsOf(SPHSchema, 5, [0, 0, 0]);
        const writes = (): number => vi.mocked(h.core.write).mock.calls.length;
        const before = writes();
        rebase.write(5, [0, 0, 0]);
        expect(writes()).toBe(before);
        rebase.write(6, [0, 0, 0]);
        expect(writes()).toBe(before + 1);
        rebase.write(6, [0, 1, 0]);
        expect(writes()).toBe(before + 2);
    });

    it('esquema sem posição em duas partes é erro', () => {
        const h = workHarness();
        const flat = new StructSchema('FlatParticle', { pos: FieldType.vec4f });
        expect(() => new ParticleRebase(h.ctx, flat)).toThrow(/posições em duas partes/);
    });

    it('o programa é um só: lê o pool pelo slot `bodies` e os parâmetros pelo slot `work`', () => {
        expect(particleRebaseResources.particles.resource.provider).toEqual({ slot: 'bodies' });
        expect(particleRebaseResources.params.resource.provider).toEqual({
            slot: 'work',
            descriptor: 'rebase_params',
        });
        expect(PARTICLE_REBASE.shader).toBe(particleRebase);
        // O quarto componente do bloco (o registro do corpo) não é tocado: só x, y e z são gravados.
        expect(kernel).not.toMatch(/rebase_particles\[at \+ 3u\]\s*=/);
        expect(/const REBASE_FIELDS: u32 = (\d+)u;/.exec(kernel)![1]).toBe('4');
    });
});
