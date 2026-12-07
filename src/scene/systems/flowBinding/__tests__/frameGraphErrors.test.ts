/**
 * Os erros de declaração na ordem do quadro (spec 043, SC-004): cada um recusa um estágio — ele fica fora do quadro — e
 * o motor anuncia o erro nomeando os estágios e o dado.
 */
import { describe, expect, it } from 'vitest';
import type { Frame } from '../../../../core/contracts/Frame';
import { Flow } from '../../../flows/Flow';
import type { FlowContext } from '../../../flows/FlowRegistry';
import type { TransitionContext } from '../../../flows/FlowBinding';
import type { FlowTransitions } from '../../../flows/FlowTransitions';
import { use, type FrameAccess } from '../../../flows/frameAccess';
import type { Resource } from '../../../contracts/Resource';
import type { ResourceDirectory } from '../../../contracts/ResourceDirectory';
import type {
    EngineErrorPayload,
    FrameDatumMissingPayload,
    FrameGraphChangedPayload,
} from '../../../events/EventMap';
import { ProbeCam, probeScene } from '../../../__tests__/helpers/probeFlow';

/** Um estágio sem pipelines: declara `uses`, anota a gravação e, se pedido, pede um dado ao diretório. */
class StageFlow extends Flow<Record<string, never>, 'idle'> {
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
    private readonly resources: ResourceDirectory;

    constructor(
        ctx: FlowContext,
        readonly type: string,
        override readonly uses: readonly FrameAccess[],
        private readonly sequence: string[],
        private readonly ask?: () => Resource | undefined,
    ) {
        super();
        this.resources = ctx.resources;
    }

    dispatch(_frame: Frame): void {
        const resource = this.ask?.();
        if (resource !== undefined) this.resources.bufferOf(resource, 'cam');
        this.sequence.push(this.type);
    }
}

async function setup() {
    const s = await probeScene();
    const sequence: string[] = [];
    const errors: EngineErrorPayload[] = [];
    const changes: FrameGraphChangedPayload[] = [];
    const missing: FrameDatumMissingPayload[] = [];
    s.scene.events.on('engineError', (e) => errors.push(e));
    s.scene.events.on('frameGraphChanged', (e) => changes.push(e));
    s.scene.events.on('frameDatumMissing', (e) => missing.push(e));
    const add = (type: string, uses: readonly FrameAccess[], ask?: () => Resource | undefined) =>
        s.scene.flows.register((ctx) => new StageFlow(ctx, type, uses, sequence, ask), {
            type,
            phase: 'forward',
        });
    const frame = (): string[] => {
        sequence.length = 0;
        s.frame();
        return [...sequence];
    };
    return { ...s, add, frame, errors, changes, missing };
}

describe('os erros de declaração na ordem do quadro (spec 043)', () => {
    it('ciclo: o último estágio pronto que o fecha fica fora, com os estágios e os dados na mensagem', async () => {
        const s = await setup();
        s.add('A', [use.pool('X', { access: 'write' }), use.pool('Y')]);
        expect(s.frame()).toEqual(['A']);
        s.add('B', [use.pool('Y', { access: 'write' }), use.pool('X')]);
        expect(s.frame()).toEqual(['A']);
        const error = s.errors.find((e) => e.stage === 'frameGraph');
        expect(error?.message).toMatch(/ciclo/);
        expect(error?.message).toContain("'pool:X'");
        expect(error?.message).toContain("'pool:Y'");
        expect(error?.message).toContain("'B' fica fora do quadro");
        expect(s.changes.at(-1)?.rejected.map((r) => [r.flow, r.code])).toEqual([['B', 'cycle']]);
    });

    it('dois escritores sem sequência: recusado; com `after`, os dois entram na sequência declarada', async () => {
        const s = await setup();
        s.add('Desenho', [use.pool('cor', { access: 'write' })]);
        s.frame();
        const sky = s.add('Ceu', [use.pool('cor', { access: 'readWrite' })]);
        expect(s.frame()).toEqual(['Desenho']);
        expect(s.changes.at(-1)?.rejected.map((r) => r.code)).toEqual(['unordered-writers']);
        expect(s.errors.at(-1)?.message).toContain("'pool:cor'");
        s.scene.flows.unregister(sky);
        s.add('Ceu', [use.pool('cor', { access: 'readWrite', after: ['Desenho'] })]);
        expect(s.frame()).toEqual(['Desenho', 'Ceu']);
        expect(s.changes.at(-1)?.rejected).toEqual([]);
    });

    it('acesso não declarado: o estágio que pediu ao diretório fica fora a partir da montagem seguinte', async () => {
        const s = await setup();
        const cam = new ProbeCam();
        s.scene.world.insert(cam);
        s.add('Curioso', [], () => cam);
        expect(s.frame()).toEqual(['Curioso']);
        expect(s.frame()).toEqual([]);
        const rejection = s.changes.at(-1)?.rejected[0];
        expect(rejection?.code).toBe('undeclared-access');
        expect(rejection?.message).toContain("'Curioso'");
        expect(rejection?.message).toContain("'desc:ProbeCam.cam'");
    });

    it('declarado, o mesmo pedido passa', async () => {
        const s = await setup();
        const cam = new ProbeCam();
        s.scene.world.insert(cam);
        s.add('Atento', [use.descriptor(ProbeCam.schema, 'cam')], () => cam);
        s.frame();
        expect(s.frame()).toEqual(['Atento']);
        expect(s.errors.filter((e) => e.stage === 'frameGraph')).toEqual([]);
    });
});
