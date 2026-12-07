/**
 * A preparação do quadro na ordem do grafo (spec 043, US3): o `framePrepare` de quem lê uma marca de produção vem
 * depois do de quem a faz, qualquer que seja a ordem de registro.
 */
import { describe, expect, it } from 'vitest';
import { Flow } from '../../../flows/Flow';
import type { FlowContext } from '../../../flows/FlowRegistry';
import type { TransitionContext } from '../../../flows/FlowBinding';
import type { FlowTransitions } from '../../../flows/FlowTransitions';
import { use, type FrameAccess } from '../../../flows/frameAccess';
import type { ResourceDirectory } from '../../../contracts/ResourceDirectory';
import { ProbeCam, probeScene } from '../../../__tests__/helpers/probeFlow';

type Ctx = TransitionContext<Record<string, never>>;

/** O quadro do teste, contado por fora do motor. */
interface Clock {
    n: number;
}

/** Produz a câmera de prova em quadros alternados (a marca muda a cada quadro). */
class Producer extends Flow<Record<string, never>, 'idle'> {
    readonly type = 'Producer';
    readonly slots = {};
    override readonly uses: readonly FrameAccess[] = [
        use.descriptor(ProbeCam.schema, 'cam', { access: 'write' }),
    ];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;
    /** O que marcou em cada quadro do teste. */
    readonly marked = new Map<number, boolean>();

    constructor(cam: ProbeCam, clock: Clock) {
        super();
        this.transitions = {
            '*': {
                slotsResolved: 'ignore',
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        const value = clock.n % 2 === 0;
                        this.marked.set(clock.n, value);
                        c.produced(cam, 'cam', value);
                    },
                },
            },
        };
    }

    dispatch(): void {}
}

/** Lê a marca no `framePrepare` e anota o que viu e o que o produtor marcou no mesmo quadro. */
class Consumer extends Flow<Record<string, never>, 'idle'> {
    readonly type = 'Consumer';
    readonly slots = {};
    override readonly uses: readonly FrameAccess[] = [use.descriptor(ProbeCam.schema, 'cam')];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;
    /** O que viu em cada quadro do teste. */
    readonly seen = new Map<number, boolean>();
    private readonly resources: ResourceDirectory;

    constructor(ctx: FlowContext, cam: ProbeCam, clock: Clock) {
        super();
        this.resources = ctx.resources;
        this.transitions = {
            '*': {
                slotsResolved: 'ignore',
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: () => {
                        this.seen.set(clock.n, this.resources.isProduced(cam, 'cam'));
                    },
                },
            },
        };
    }

    dispatch(): void {}
}

/** Os quadros em que o consumidor viu outra marca que a feita pelo produtor no mesmo quadro. */
function stale(consumer: Consumer, producer: Producer, from: number): number[] {
    const out: number[] = [];
    for (const [n, value] of producer.marked) {
        if (n >= from && consumer.seen.has(n) && consumer.seen.get(n) !== value) out.push(n);
    }
    return out;
}

describe('a preparação do quadro na ordem do grafo (spec 043)', () => {
    it('quem lê a marca de produção, registrado antes do produtor, a vê do quadro em que ela é feita', async () => {
        const s = await probeScene();
        const clock: Clock = { n: 0 };
        const cam = new ProbeCam();
        s.scene.world.insert(cam);
        const consumer = s.scene.flows.register((ctx) => new Consumer(ctx, cam, clock), {
            type: 'Consumer',
            phase: 'physics',
        }).flow!;
        const producer = s.scene.flows.register(() => new Producer(cam, clock), {
            type: 'Producer',
            phase: 'post',
        }).flow!;
        for (clock.n = 1; clock.n <= 8; clock.n++) s.frame();
        // Os primeiros quadros são preparados antes de a ordem ser montada (na ordem de criação); dali em diante, na do
        // grafo: o consumidor vê a marca do quadro, não a do anterior.
        expect(producer.marked.size).toBeGreaterThan(4);
        expect(stale(consumer, producer, 3)).toEqual([]);
    });

    it('um estágio criado depois (como o de um tipo de corpo) entra no lugar que o grafo dá', async () => {
        const s = await probeScene();
        const clock: Clock = { n: 0 };
        const cam = new ProbeCam();
        s.scene.world.insert(cam);
        const consumer = s.scene.flows.register((ctx) => new Consumer(ctx, cam, clock), {
            type: 'Consumer',
            phase: 'physics',
        }).flow!;
        for (clock.n = 1; clock.n <= 3; clock.n++) s.frame();
        const producer = s.scene.flows.register(() => new Producer(cam, clock), {
            type: 'Producer',
            phase: 'post',
        }).flow!;
        for (clock.n = 4; clock.n <= 12; clock.n++) s.frame();
        expect(stale(consumer, producer, 7)).toEqual([]);
        expect(s.scene.flows.frameOrder().map((f) => f.type)).toEqual(['Producer', 'Consumer']);
    });
});
