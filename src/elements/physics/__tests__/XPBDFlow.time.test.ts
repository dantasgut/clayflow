import { describe, expect, it } from 'vitest';
import { XPBDFlow } from '../flows/XPBDFlow';
import { SoftBody } from '../bodies/SoftBody';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
import { countPasses, paramsOffset } from './helpers/recordingFrame';
import { solverScene } from './helpers/solverScene';
import { stepClock } from '../../gpu/shaders/stepClock';
import { xpbdPredict } from '../shaders/xpbd';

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
        expect(
            passes.filter((p) => p.label === 'XPBDFlow.predict').map((p) => paramsOffset(p)),
        ).toEqual([0, 512, 1024, 1536, 2048, 2560]);
    });

    it('os parâmetros por evento: cada região leva os substeps e a iteração dela; o quadro seguinte não escreve nada', async () => {
        const { step, writes } = await setup(4);
        writes.length = 0;
        step(1 / 60);
        const w = paramWrites(writes);
        expect(w).toHaveLength(1);
        const u32 = new Uint32Array(
            w[0]!.bytes.buffer,
            w[0]!.bytes.byteOffset,
            w[0]!.bytes.byteLength / 4,
        );
        // As regiões de todas as iterações que um quadro pode ter (o teto de passos do relógio × os substeps): a
        // duração do substep e o tempo dos campos saem do relógio da cena no kernel (`step_clock.wgsl`).
        const iterations = Math.ceil(u32.length / 128);
        expect(iterations).toBe(4 * 4);
        for (let i = 0; i < iterations; i++) {
            // Duas regiões por iteração (a do substep e a das avulsas): `substeps` na palavra 3, `iteration` na 12.
            expect(u32[i * 128 + 3]).toBe(4);
            expect(u32[i * 128 + 12]).toBe(i);
            expect(u32[i * 128 + 64 + 12]).toBe(i);
        }
        writes.length = 0;
        step(1 / 60);
        step(3 / 60);
        expect(paramWrites(writes)).toHaveLength(0);
    });

    it('os kernels leem a duração do substep e o tempo dos campos do relógio da cena', () => {
        expect(xpbdPredict.source).toContain('let dt = time_substep_dt(params.substeps);');
        expect(xpbdPredict.source).toContain('time_substep(params.iteration, params.substeps)');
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
