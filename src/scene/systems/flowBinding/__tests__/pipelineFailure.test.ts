/**
 * O pipeline do motor que o device recusa na criação (C7): o erro de validação chega depois, pelo escopo de erro, e
 * vira falha da prontidão da cena (`whenReady` falha com ela) e `engineError`, com o nome do Flow e do pipeline.
 */
import { describe, expect, it } from 'vitest';
import {
    ProbeBody,
    ProbeCam,
    ProbeFlow,
    probeParams,
    probeScene,
} from '../../../__tests__/helpers/probeFlow';

describe('o pipeline que não compila (C7)', () => {
    it('vira falha da prontidão e engineError, com o Flow e o pipeline', async () => {
        const { scene, counting, frame } = await probeScene();
        counting.core.withErrorScope = (async <T>(
            _f: GPUErrorFilter,
            body: () => T | Promise<T>,
        ) => {
            await body();
            throw new Error("palavra reservada 'move'");
        }) as typeof counting.core.withErrorScope;
        const errors: string[] = [];
        scene.events.on('engineError', (e) => errors.push(e.message));
        scene.flows.register(() => new ProbeFlow(probeParams), {
            type: 'ProbeFlow',
            phase: 'physics',
            bodyType: 'ProbeBody',
        });
        scene.world.insert(new ProbeBody());
        scene.world.insert(new ProbeCam());
        frame();
        const readiness = scene.resourceSystem.readiness;
        await readiness.settled();
        expect(readiness.failed).toEqual([
            "Flow 'ProbeFlow', pipeline 'main': palavra reservada 'move'",
        ]);
        expect(errors.some((m) => m.includes("Flow 'ProbeFlow', pipeline 'main'"))).toBe(true);
    });
});
