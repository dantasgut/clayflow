import { describe, expect, it } from 'vitest';
import { PBFSimParamsSchema } from '../schemas/simParams';

/** O passo entre as regiões dos parâmetros (o tamanho deles alinhado a 256 bytes). */
const REGION = Math.ceil(PBFSimParamsSchema.stride / 256) * 256;
import { PBFFlow } from '../flows/PBFFlow';
import { FluidBody } from '../bodies/FluidBody';
import { countPasses } from './helpers/recordingFrame';
import { solverScene } from './helpers/solverScene';

async function setup(substeps: number) {
    const s = await solverScene();
    s.scene.flows.register((ctx) => new PBFFlow(ctx, { substeps, solverIters: 3 }), {
        type: 'PBFFlow',
        phase: 'physics',
        bodyType: 'PBFSchema',
    });
    s.scene.world.insert(new FluidBody({ algorithm: 'PBF', position: [0, 0, 0] }));
    return s;
}

describe('PBFFlow — avanço governado pelo Time (slots)', () => {
    it('simula já no primeiro quadro (vizinhança preparada em framePrepare)', async () => {
        const { step } = await setup(1);
        expect(countPasses(step(1 / 60), 'PBFFlow.predict')).toBe(1);
    });

    it('steps × substeps iterações, vizinhança reconstruída antes de cada predict', async () => {
        const { step } = await setup(2);
        const passes = step(2 / 60);
        expect(countPasses(passes, 'PBFFlow.predict')).toBe(4);
        expect(countPasses(passes, 'PBFFlow.density_lambda')).toBe(12);
        const order = passes
            .map((p) => p.label)
            .filter((l) => l === 'NS.neighbors' || l === 'PBFFlow.predict');
        expect(order).toEqual(
            Array.from({ length: 4 }, () => ['NS.neighbors', 'PBFFlow.predict']).flat(),
        );
        const xsph = passes.filter((p) => p.label === 'PBFFlow.xsph');
        // Grupos por frequência (spec 031): `frame` (o relógio), `stage` (pool, vizinhança) e `draw` (parâmetros, único
        // dinâmico).
        expect(xsph.map((p) => p.offsets[2]?.[0])).toEqual([0, REGION, 2 * REGION, 3 * REGION]);
        expect(
            xsph.every(
                (p) =>
                    p.offsets.length === 3 && p.offsets.slice(0, 2).every((o) => o === undefined),
            ),
        ).toBe(true);
    });

    it('os parâmetros por evento: cada região leva os substeps e a iteração dela; o quadro seguinte não escreve nada', async () => {
        const { step, writes } = await setup(2);
        const params = () =>
            writes.filter((w) =>
                (w.spec as { discriminator: string }).discriminator.includes('pbf_params:'),
            );
        writes.length = 0;
        step(1 / 60);
        const w = params();
        expect(w).toHaveLength(1);
        const bytes = w[0]!.bytes;
        const region = (i: number): Record<string, unknown> =>
            PBFSimParamsSchema.unpack(
                bytes.buffer.slice(bytes.byteOffset + i * REGION) as ArrayBuffer,
                0,
            );
        // As regiões de todas as iterações que um quadro pode ter (o teto de passos do relógio × os substeps): a
        // duração do substep e o tempo dos campos saem do relógio da cena no kernel (`step_clock.wgsl`).
        const substeps = region(0).substeps as number;
        expect(substeps).toBeGreaterThanOrEqual(2);
        const iterations = Math.ceil(bytes.byteLength / REGION);
        expect(iterations).toBe(4 * substeps);
        for (let i = 0; i < iterations; i++) {
            expect(region(i).substeps).toBe(substeps);
            expect(region(i).iteration).toBe(i);
        }
        writes.length = 0;
        step(1 / 60);
        step(3 / 60);
        expect(params()).toHaveLength(0);
    });

    it('steps = 0 não grava passes; nada criado na gravação', async () => {
        const s = await setup(1);
        s.scene.time.pausePhysics();
        expect(s.step(1 / 60)).toHaveLength(0);
        s.scene.time.resumePhysics();
        expect(countPasses(s.step(3 / 60), 'PBFFlow.predict')).toBe(3);
        expect(s.createdWhileRecording()).toBe(0);
    });
});
