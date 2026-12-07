/**
 * O estágio que não roda no quadro (spec 043, US5): `ctx.idle()` no `framePrepare` tira o estágio da gravação daquele
 * quadro sem tirá-lo do grafo; quem lê pergunta ao slot se o dado é do quadro (`fresh`).
 */
import { describe, expect, it } from 'vitest';
import type { Frame } from '../../../../core/contracts/Frame';
import { Flow } from '../../../flows/Flow';
import type { TransitionContext } from '../../../flows/FlowBinding';
import type { FlowTransitions } from '../../../flows/FlowTransitions';
import { use, type FrameAccess } from '../../../flows/frameAccess';
import { TemporalChannel } from '../../TemporalChannel';
import { boundChannelOf } from '../channelBinding';
import { probeScene } from '../../../__tests__/helpers/probeFlow';

type Ctx = TransitionContext<Record<string, never>>;

/** Escreve o pool `X`; para nos quadros em que `pause()` diz. */
class Writer extends Flow<Record<string, never>, 'idle'> {
    readonly type = 'Writer';
    readonly slots = {};
    override readonly uses: readonly FrameAccess[] = [use.pool('X', { access: 'write' })];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    constructor(
        pause: () => boolean,
        private readonly sequence: string[],
    ) {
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
                        if (pause()) c.idle();
                    },
                },
            },
        };
    }

    dispatch(_frame: Frame): void {
        this.sequence.push(this.type);
    }
}

/** Lê o pool `X`. */
class Reader extends Flow<Record<string, never>, 'idle'> {
    readonly type = 'Reader';
    readonly slots = {};
    override readonly uses: readonly FrameAccess[] = [use.pool('X')];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx> = {
        '*': {
            slotsResolved: 'ignore',
            slotLost: 'ignore',
            pipelinesCompiled: 'ignore',
            bindGroupReplaced: 'ignore',
        },
    };

    constructor(private readonly sequence: string[]) {
        super();
    }

    dispatch(_frame: Frame): void {
        this.sequence.push(this.type);
    }
}

describe('o estágio que não roda no quadro (spec 043)', () => {
    it('parado, não é gravado no quadro, segue na ordem e volta no seguinte', async () => {
        const s = await probeScene();
        const sequence: string[] = [];
        let paused = false;
        s.scene.flows.register(() => new Reader(sequence), { type: 'Reader', phase: 'forward' });
        s.scene.flows.register(() => new Writer(() => paused, sequence), {
            type: 'Writer',
            phase: 'post',
        });
        const frame = (): string[] => {
            sequence.length = 0;
            s.frame();
            return [...sequence];
        };
        frame();
        expect(frame()).toEqual(['Writer', 'Reader']);
        paused = true;
        expect(frame()).toEqual(['Reader']);
        // Parar não refaz a ordem: o escritor segue no grafo, antes de quem o lê.
        expect(s.scene.flows.frameOrder().map((f) => f.type)).toEqual(['Writer', 'Reader']);
        paused = false;
        expect(frame()).toEqual(['Writer', 'Reader']);
    });

    it('a série é do quadro só se foi gravada nele e o escritor não parou', () => {
        const channel = new TemporalChannel('A.b', 2);
        channel.replaceSlices([{}, {}]);
        let notIdle = true;
        const bound = boundChannelOf(
            channel,
            () => undefined,
            () => undefined,
            () => notIdle,
        );
        channel.advance(1);
        expect(bound.fresh).toBe(false);
        channel.markWritten({ frame: 1, elapsed: 0 });
        expect(bound.fresh).toBe(true);
        notIdle = false;
        expect(bound.fresh).toBe(false);
        notIdle = true;
        channel.advance(2);
        expect(bound.fresh).toBe(false);
    });
});
