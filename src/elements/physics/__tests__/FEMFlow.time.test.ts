import { PositionStepParamsSchema } from '../shaders/positionStep';
import { describe, expect, it } from 'vitest';
import { FEMFlow } from '../flows/FEMFlow';
import { SoftBody } from '../bodies/SoftBody';
import { FEMSchema } from '../bodies/schemas/FEMSchema';
import { countPasses, paramsOffset } from './helpers/recordingFrame';
import { solverScene } from './helpers/solverScene';

async function setup(substeps: number) {
    const s = await solverScene();
    s.scene.flows.register((ctx) => new FEMFlow(ctx, { substeps }), {
        type: 'FEMFlow',
        phase: 'physics',
        bodyType: FEMSchema.name,
    });
    s.scene.world.insert(new SoftBody({ algorithm: 'FEM', position: [0, 1, 0], mass: 1 }));
    return s;
}

describe('FEMFlow — avanço governado pelo Time (slots)', () => {
    it('iterações = steps × substeps com offsets por região', async () => {
        const { step } = await setup(2);
        const passes = step(2 / 60);
        expect(countPasses(passes, 'FEMFlow.predict')).toBe(4);
        expect(countPasses(passes, 'FEMFlow.velocity_update')).toBe(4);
        // A predição é a fase comum: os parâmetros do passo, uma região por iteração.
        expect(passes.filter((p) => p.label === 'FEMFlow.predict').map(paramsOffset)).toEqual([
            0, 256, 512, 768,
        ]);
        // A velocidade lê os parâmetros do FEM, que não mudam de uma iteração para a outra: uma região só.
        expect(
            passes.filter((p) => p.label === 'FEMFlow.velocity_update').map(paramsOffset),
        ).toEqual([0, 0, 0, 0]);
    });

    it('os parâmetros por evento: cada região leva os substeps e a iteração dela; o quadro seguinte não escreve nada', async () => {
        const { step, writes } = await setup(4);
        const params = () =>
            writes.filter((x) =>
                (x.spec as { discriminator: string }).discriminator.includes('position_step'),
            );
        writes.length = 0;
        step(1 / 60);
        const w = params();
        expect(w).toHaveLength(1);
        const u32 = new Uint32Array(
            w[0]!.bytes.buffer,
            w[0]!.bytes.byteOffset,
            w[0]!.bytes.byteLength / 4,
        );
        // As regiões das fases comuns, de todas as iterações que um quadro pode ter (o teto de passos do relógio × os
        // substeps): a duração do substep e o tempo dos campos saem do relógio da cena no kernel (`step_clock.wgsl`).
        const iterations = Math.ceil(u32.length / 64);
        expect(iterations).toBe(4 * 4);
        for (let i = 0; i < iterations; i++) {
            expect(u32[i * 64 + PositionStepParamsSchema.offsetOf('substeps') / 4]).toBe(4);
            expect(u32[i * 64 + PositionStepParamsSchema.offsetOf('iteration') / 4]).toBe(i);
        }
        writes.length = 0;
        step(1 / 60);
        step(3 / 60);
        expect(params()).toHaveLength(0);
    });

    it('steps = 0 não grava passes; nada criado na gravação', async () => {
        const s = await setup(1);
        s.scene.time.scale = 0;
        expect(s.step(1 / 60)).toHaveLength(0);
        s.scene.time.scale = 1;
        expect(countPasses(s.step(3 / 60), 'FEMFlow.predict')).toBe(3);
        expect(s.createdWhileRecording()).toBe(0);
    });
});
