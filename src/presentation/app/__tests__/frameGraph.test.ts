/**
 * O grafo do quadro exportado pela aplicação (spec 043, US8): os estágios na ordem, as dependências com o dado e o
 * tempo de GPU de cada estágio no último quadro medido (SC-011: a soma dos tempos dos estágios contra o total).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Frame } from '../../../scene/contracts/gpu';
import { createScene } from '../../../scene/SceneContext';
import { fakeSceneCore } from '../../../scene/__tests__/helpers/fakeSceneCore';
import { Flow } from '../../../scene/flows/Flow';
import type { TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import { gpuFrameTimedOf } from '../../../scene/systems/ExecutionSystem';
import { Application } from '../../../platform/web/Application';

vi.mock('../../flows/defaults', () => ({
    registerPresentationDefaults: () => ({}),
    releasePresentationDefaults: () => true,
}));

class Stage extends Flow<Record<string, never>, 'idle'> {
    readonly slots = {};
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<
        'idle',
        TransitionContext<Record<string, never>>
    > = {
        '*': {
            slotsResolved: 'ignore',
            slotLost: 'ignore',
            pipelinesCompiled: 'ignore',
            bindGroupReplaced: 'ignore',
        },
    };

    constructor(
        readonly type: string,
        override readonly uses: readonly FrameAccess[],
    ) {
        super();
    }

    dispatch(_frame: Frame): void {}
}

describe('o grafo do quadro exportado (spec 043)', () => {
    it('a ordem, as dependências com o dado e o tempo de cada estágio contra o total do quadro', async () => {
        const { core } = fakeSceneCore();
        const scene = createScene({ core });
        const app = await Application.create({
            canvas: document.createElement('canvas'),
            scene,
            autoResize: false,
        });
        expect(app.frameGraph()).toBeUndefined();
        scene.flows.register(() => new Stage('Le', [use.pool('X')]), {
            type: 'Le',
            phase: 'forward',
        });
        scene.flows.register(() => new Stage('Escreve', [use.pool('X', { access: 'write' })]), {
            type: 'Escreve',
            phase: 'post',
        });
        app.step();
        // Um quadro medido: os escopos da gravação `fase/estágio/passe`, em nanossegundos.
        scene.events.emit(
            'gpuFrameTimed',
            gpuFrameTimedOf({
                gpuFrame: 1,
                gpuTimeMs: 3,
                spanMs: 3,
                scopesNs: { 'post/Escreve/a': 2e6, 'forward/Le/b': 1e6 },
                stagesNs: {},
            } as unknown as Parameters<typeof gpuFrameTimedOf>[0]),
        );
        const graph = app.frameGraph()!;
        expect(graph.order).toEqual(['Escreve', 'Le']);
        expect(graph.edges).toEqual([{ from: 'Escreve', to: 'Le', datum: 'pool:X' }]);
        expect(graph.nodes.map((n) => [n.name, n.phase, n.idle, n.ms])).toEqual([
            ['Escreve', 'post', false, 2],
            ['Le', 'forward', false, 1],
        ]);
        const sum = graph.nodes.reduce((n, x) => n + (x.ms ?? 0), 0);
        expect(sum).toBeCloseTo(3, 9);
        expect(graph.epoch).toBeGreaterThan(0);
        app.dispose();
    });
});
