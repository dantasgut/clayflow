import { describe, expect, it } from 'vitest';
import { XPBDFlow } from '../flows/XPBDFlow';
import { SoftBody } from '../bodies/SoftBody';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
import { countPasses, paramsOffset } from './helpers/recordingFrame';
import { solverScene } from './helpers/solverScene';
import { stepClock } from '../../gpu/shaders/stepClock';
import { PositionStepParamsSchema, positionPredict } from '../shaders/positionStep';
import { SimParamsSchema } from '../schemas/simParams';

async function setup(substeps: number) {
    const s = await solverScene();
    const reg = s.scene.flows.register((ctx) => new XPBDFlow(ctx, { substeps }), {
        type: 'XPBDFlow',
        phase: 'physics',
        bodyType: XPBDSoftSchema.name,
    });
    const first = new SoftBody({ algorithm: 'XPBD', position: [0, 1, 0], mass: 1 });
    s.scene.world.insert(first);
    return { ...s, first, flow: () => reg.flow! };
}

const paramWrites = (writes: Awaited<ReturnType<typeof solverScene>>['writes']) =>
    writes.filter((w) =>
        (w.spec as { discriminator: string }).discriminator.includes('xpbd_sim_params'),
    );

describe('XPBDFlow — avanço governado pelo Time (slots)', () => {
    it('instanciado pela C2 no primeiro corpo; iterações = steps × substeps, cada uma nas suas regiões (a do substep e a das avulsas)', async () => {
        const { step, flow } = await setup(2);
        expect(flow().lifecycle).toBe('ready');
        const passes = step(3 / 60);
        expect(countPasses(passes, 'XPBDFlow.predict')).toBe(6);
        expect(countPasses(passes, 'XPBDFlow.velocity_update')).toBe(6);
        // A predição é a fase comum: os parâmetros do passo, uma região de 256 bytes por iteração.
        expect(
            passes.filter((p) => p.label === 'XPBDFlow.predict').map((p) => paramsOffset(p)),
        ).toEqual([0, 256, 512, 768, 1024, 1280]);
        // A velocidade lê os parâmetros do XPBD, que não mudam de uma iteração para a outra: uma região só.
        expect(
            passes
                .filter((p) => p.label === 'XPBDFlow.velocity_update')
                .map((p) => paramsOffset(p)),
        ).toEqual([0, 0, 0, 0, 0, 0]);
    });

    it('os parâmetros por evento: cada região leva os substeps e a iteração dela; o quadro seguinte não escreve nada', async () => {
        const { step, writes } = await setup(4);
        writes.length = 0;
        step(1 / 60);
        // Os parâmetros do XPBD: uma região (os substeps, as contagens, as iterações das restrições).
        const w = paramWrites(writes);
        expect(w).toHaveLength(1);
        const own = new Uint32Array(w[0]!.bytes.buffer, w[0]!.bytes.byteOffset, 4);
        expect(own[SimParamsSchema.offsetOf('substeps') / 4]).toBe(4);
        // Os das fases comuns: as regiões de todas as iterações que um quadro pode ter (o teto de passos do relógio ×
        // os substeps); a duração do substep e o tempo dos campos saem do relógio da cena no kernel.
        const steps = writes.filter((x) =>
            (x.spec as { discriminator: string }).discriminator.includes('position_step'),
        );
        expect(steps).toHaveLength(1);
        const u32 = new Uint32Array(
            steps[0]!.bytes.buffer,
            steps[0]!.bytes.byteOffset,
            steps[0]!.bytes.byteLength / 4,
        );
        const iterations = Math.ceil(u32.length / 64);
        expect(iterations).toBe(4 * 4);
        for (let i = 0; i < iterations; i++) {
            expect(u32[i * 64 + PositionStepParamsSchema.offsetOf('substeps') / 4]).toBe(4);
            expect(u32[i * 64 + PositionStepParamsSchema.offsetOf('iteration') / 4]).toBe(i);
        }
        writes.length = 0;
        step(1 / 60);
        step(3 / 60);
        expect(paramWrites(writes)).toHaveLength(0);
        expect(
            writes.filter((x) =>
                (x.spec as { discriminator: string }).discriminator.includes('position_step'),
            ),
        ).toHaveLength(0);
    });

    it('os kernels leem a duração do substep e o tempo dos campos do relógio da cena', () => {
        expect(positionPredict.source).toContain(
            'let dt = time_substep_dt(position_step.substeps);',
        );
        expect(positionPredict.source).toContain(
            'time_substep(position_step.iteration, position_step.substeps)',
        );
        expect(stepClock.source).toContain(
            'return time.stepBase + f32(time.firstStep + k) * time.stepDt;',
        );
    });

    it('steps = 0 não grava passes', async () => {
        const { step, scene } = await setup(1);
        scene.time.pausePhysics();
        expect(step(1 / 60)).toHaveLength(0);
    });

    it('mais passos no quadro: o uniform cresce em framePrepare e é religado; nada é criado na gravação', async () => {
        const s = await setup(8);
        s.step(1 / 60);
        const passes = s.step(4 / 60);
        expect(countPasses(passes, 'XPBDFlow.predict')).toBe(32);
        expect(s.createdWhileRecording()).toBe(0);
    });

    it('restrições: o pipeline de distância é preparado quando o pool de restrições aparece (slotChanged)', async () => {
        const s = await setup(1);
        expect(countPasses(s.step(), 'XPBDFlow.distance_solve')).toBe(0);
        const second = new SoftBody({ algorithm: 'XPBD', position: [0.1, 1, 0], mass: 1 });
        s.scene.world.insert(second);
        s.scene.world.insert(
            new DistanceConstraint({
                a: { body: s.first, index: 0 },
                b: { body: second, index: 0 },
                restLength: 0.1,
                compliance: 0,
            }),
        );
        expect(countPasses(s.step(), 'XPBDFlow.distance_solve')).toBe(1);
        expect(s.flow().lifecycle).toBe('ready');
    });
});
