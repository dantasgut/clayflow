import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RigidBody } from '../bodies/RigidBody';
import type { StorageBufferSpec } from '../../../scene/contracts/gpu';
import { AtomicAllocCounterSchema } from '../../gpu/compute/schemas';
import { RBSimParamsSchema } from '../schemas/simParams';
import { RB_COLORS, RBContactSchema, RBWarmEntrySchema } from '../schemas/simState';
import { lcpScene } from './helpers/lcpScene';

async function setup(
    bodies: number,
    options: { maxContactsPerBody?: number; maxBinding?: number } = {},
) {
    const s = await lcpScene(
        {
            substeps: 2,
            ...(options.maxContactsPerBody !== undefined
                ? { maxContactsPerBody: options.maxContactsPerBody }
                : {}),
        },
        options.maxBinding,
    );
    s.scene.world.insert(new RigidBody({ shape: 'box', mass: 0, halfExtents: [10, 0.5, 10] }));
    for (let i = 0; i < bodies; i++) {
        s.scene.world.insert(
            new RigidBody({ shape: 'sphere', radius: 0.3, mass: 1, position: [i, 2, 0] }),
        );
    }
    return s;
}

const created = (core: Awaited<ReturnType<typeof setup>>['core'], prefix: string) =>
    vi
        .mocked(core.create)
        .mock.calls.map((c) => c[0] as StorageBufferSpec)
        .filter((spec) => spec.discriminator?.startsWith(prefix) === true);

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('LCPFlow — contatos compactados (R19)', () => {
    it('capacidade = min(N·M·4, N × maxContactsPerBody, limite de binding / 128)', async () => {
        expect((await setup(0)).flow().contactCapacity(1000, 1001)).toBe(32_000);
        expect((await setup(0, { maxContactsPerBody: 4 })).flow().contactCapacity(1000, 1001)).toBe(
            4000,
        );
        expect((await setup(0)).flow().contactCapacity(3, 2)).toBe(24); // 3 × 2 pares × 4 contatos
        // 8000 / 128: a linha do solve é o maior dos dois registros por contato.
        expect((await setup(0, { maxBinding: 8000 })).flow().contactCapacity(1000, 1001)).toBe(62);
    });

    it('buffers de contatos, linhas do solve e partida a quente dimensionados pela capacidade, não por N·M (em framePrepare)', async () => {
        const s = await setup(40);
        s.step(1 / 60);
        // 41 corpos × 41 formas; capacidade = 41 × 32 = 1312 < 41 × 41 × 4 (descritores do trabalho, spec 039)
        const capacity = 41 * 32;
        // O contato (só geometria, 64 B) e a linha do solve (128 B), no mesmo índice; e a aresta de cada contato para a
        // coloração (`vec4u`) e a lista dos pares por cor dela.
        expect(created(s.core, 'lcp_contacts:').at(-1)!.byteSize).toBe(capacity * 64);
        expect(created(s.core, 'lcp_rows:').at(-1)!.byteSize).toBe(
            capacity * RBContactSchema.stride,
        );
        expect(RBContactSchema.stride).toBe(128);
        expect(created(s.core, 'lcp_contact_edges:').at(-1)!.byteSize).toBe(capacity * 16);
        expect(created(s.core, 'lcp_pair_colors:order:').at(-1)!.byteSize).toBe(capacity * 4);
        // Cada fatia da série: 2^k ≥ 2C entradas de 32 B (a identidade e os impulsos).
        expect(created(s.core, 'lcp_warm:').at(-1)!.byteSize).toBe(4096 * RBWarmEntrySchema.stride);
        expect(RBWarmEntrySchema.stride).toBe(32);
        // Um registro AtomicAllocCounter (a C2 alinha os buffers próprios a 16 B).
        expect(created(s.core, 'lcp_contact_counter:')[0]!.byteSize).toBe(
            Math.ceil(AtomicAllocCounterSchema.stride / 16) * 16,
        );
        expect(s.createdWhileRecording()).toBe(0);
    });

    it('por passo: contador, contatos por corpo e somas do solve zerados antes da fase estreita, a partida a quente depois da montagem; os contatos procurados uma vez', async () => {
        const s = await setup(3);
        s.step(1 / 60);
        const seq = s
            .sequence()
            .filter(
                (e) =>
                    /^clear:lcp_(contact_counter|body_split|body_delta|warm):/.test(e)
                    || e === 'pass:LCPFlow.narrow.convex'
                    || e === 'pass:LCPFlow.buildLcp'
                    || e === 'pass:LCPFlow.gravity'
                    || e === 'pass:LCPFlow.warmStore'
                    || e === 'pass:LCPFlow.commit',
            );
        expect(seq).toEqual([
            expect.stringMatching(/^clear:lcp_contact_counter:[^@]*$/),
            expect.stringMatching(/^clear:lcp_body_split:/),
            expect.stringMatching(/^clear:lcp_body_delta:/),
            'pass:LCPFlow.narrow.convex',
            'pass:LCPFlow.buildLcp',
            // A fatia atual da partida a quente (série do canal temporal), zerada depois da montagem.
            expect.stringMatching(/^clear:lcp_warm:/),
            // Dois substeps (a velocidade de cada um), sem procurar contatos de novo.
            'pass:LCPFlow.gravity',
            'pass:LCPFlow.gravity',
            'pass:LCPFlow.warmStore',
            'pass:LCPFlow.commit',
        ]);
    });

    it('a montagem percorre os contatos que há (despacho indireto pela contagem), não a capacidade', async () => {
        const s = await setup(3);
        const build = s.step(1 / 60).find((p) => p.label === 'LCPFlow.buildLcp')!;
        // Os contatos de sobra por corpo (a entrada da cor de sobra nos argumentos da coloração) e a montagem (o despacho
        // indireto dos argumentos que percorrem os contatos do passo).
        expect(build.dispatches).toEqual([
            [-1, RB_COLORS * 16],
            [-1, 0],
        ]);
    });

    it('cada região leva o passo e a posição dentro dele (o carimbo sai do relógio no kernel); capacidades nas regiões', async () => {
        const s = await setup(3);
        s.writes.length = 0;
        s.step(2 / 60);
        const w = s.writes.find((x) =>
            (x.spec as { discriminator: string }).discriminator.startsWith('lcp_sim_params:'),
        )!;
        const u32 = new Uint32Array(w.bytes.buffer, w.bytes.byteOffset, w.bytes.byteLength / 4);
        const word = (field: string): number => RBSimParamsSchema.offsetOf(field) / 4;
        // Por passo, 1 região do passo e, por substep, a dele e uma por cor do solve, de 256 B (64 u32).
        const perSubstep = 1 + RB_COLORS;
        const perStep = 1 + 2 * perSubstep;
        const regions = [0, 1, 1 + perSubstep, perStep, perStep + 1, perStep + 1 + perSubstep];
        expect(regions.map((r) => u32[r * 64 + word('substep')])).toEqual([0, 1, 2, 0, 1, 2]);
        expect(regions.map((r) => u32[r * 64 + word('step')])).toEqual([0, 0, 0, 1, 1, 1]);
        expect(regions.map((r) => u32[r * 64 + word('substeps')])).toEqual([2, 2, 2, 2, 2, 2]);
        // As regiões das cores do primeiro substep: a cor de cada uma.
        expect(
            Array.from({ length: RB_COLORS }, (_, c) => u32[(2 + c) * 64 + word('color')]),
        ).toEqual(Array.from({ length: RB_COLORS }, (_, c) => c));
        expect(u32[64 + word('max_contacts')]).toBe(64);
        expect(u32[64 + word('warm_capacity')]).toBe(128); // 2^k ≥ 2 × 64
    });

    it('excedente de contatos gera um único aviso', async () => {
        const s = await setup(1);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        s.flow().overflow(10, 0);
        expect(warn).not.toHaveBeenCalled();
        s.flow().overflow(40, 8);
        s.flow().overflow(40, 9);
        expect(warn).toHaveBeenCalledOnce();
        expect(String(warn.mock.calls[0]![0])).toMatch(/8 contatos acima da capacidade/);
    });
});
