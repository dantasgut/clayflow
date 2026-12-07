/**
 * Integração — ciclo de vida dos Flows no quadro (`ExecutionSystem`).
 *
 * Cobertura:
 *   - Flow com slot obrigatório sem recurso fica `pending` e não grava; grava a partir do quadro em que o recurso
 *     existe
 *   - a ordem sai das dependências declaradas; sem relação, desempate fixo (a prioridade não ordena)
 *   - `frameComplete` é emitido mesmo sem nenhum Flow pronto
 *   - sem dependência entre estágios, o rótulo de fase desempata na ordem fixa dos rótulos
 */
import { describe, expect, it, vi } from 'vitest';
import type { Frame } from '../../../core/contracts/Frame';
import { Flow } from '../../flows/Flow';
import type { TransitionContext } from '../../flows/FlowBinding';
import type { FlowTransitions } from '../../flows/FlowTransitions';
import type { Phase } from '../../flows/Phase';
import { use, type FrameAccess } from '../../flows/frameAccess';
import { slot } from '../../flows/slots';
import type { ExtensionRejectedPayload } from '../../events/EventMap';
import { composeWgsl } from '../../shaders/composeWgsl';
import { wgslModule } from '../../shaders/WgslModule';
import type { PointImplementation } from '../../shaders/WgslPoint';
import { createScene } from '../../SceneContext';
import { SingletonResolver } from '../../consumers/strategies/SingletonResolver';
import { countingCore } from '../helpers/countingCore';
import {
    ProbeBody,
    ProbeCam,
    ProbeCamSchema,
    ProbeFlow,
    probeParams,
    probePipeline,
    probeScene,
    probeShader,
} from '../helpers/probeFlow';

const freeSlots = {};
const camSlots = { cam: slot.singleton(ProbeCamSchema) };

/** Flow de teste sem pipelines: anota a gravação numa sequência compartilhada. */
class TestFlow<TSlots extends typeof freeSlots | typeof camSlots> extends Flow<TSlots, 'idle'> {
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', TransitionContext<TSlots>> = {
        '*': {
            slotsResolved: 'ignore',
            slotLost: 'ignore',
            pipelinesCompiled: 'ignore',
            bindGroupReplaced: 'ignore',
        },
    };

    constructor(
        readonly type: string,
        readonly slots: TSlots,
        private readonly sequence: string[],
        override readonly uses: readonly FrameAccess[] = [],
    ) {
        super();
    }

    dispatch(_frame: Frame): void {
        this.sequence.push(this.type);
    }
}

/**
 * Flow de teste com espera e leitura: pede a espera ao resolver os slots, lê a câmera quando ela vence e guarda o que
 * chegou (o estado só muda pela tabela).
 */
class WaitingFlow extends Flow<typeof camSlots, 'waiting' | 'reading' | 'done'> {
    readonly type = 'Waiting';
    readonly slots = camSlots;
    readonly seen: string[] = [];
    delivered: { descId: string; record: Record<string, unknown> | undefined } | undefined;
    protected readonly initialState = 'waiting' as const;
    protected readonly transitions: FlowTransitions<
        'waiting' | 'reading' | 'done',
        TransitionContext<typeof camSlots>
    > = {
        '*': {
            slotsResolved: {
                to: 'waiting',
                run: (_e, c) => {
                    c.timer(this.frames);
                },
            },
            slotLost: 'ignore',
            pipelinesCompiled: 'ignore',
            bindGroupReplaced: 'ignore',
        },
        waiting: {
            timerElapsed: {
                to: 'reading',
                run: (_e, c) => {
                    this.seen.push('timerElapsed');
                    c.read(c.bound.slots.cam.resource, 'cam');
                },
            },
        },
        reading: {
            readDelivered: {
                to: 'done',
                run: (e) => {
                    if (e.type !== 'readDelivered') return;
                    this.seen.push('readDelivered');
                    this.delivered = { descId: e.descId, record: e.record };
                },
            },
        },
    };

    constructor(private readonly frames: number) {
        super();
    }

    dispatch(): void {
        // Sem gravação: só a tabela.
    }
}

async function scene() {
    const s = await probeScene();
    const sequence: string[] = [];
    const add = (
        type: string,
        phase: Phase,
        priority = 0,
        needsCam = false,
        uses: readonly FrameAccess[] = [],
    ) =>
        s.scene.flows.register(
            () =>
                needsCam
                    ? new TestFlow(type, camSlots, sequence, uses)
                    : new TestFlow(type, freeSlots, sequence, uses),
            { type, phase, priority },
        ).flow!;
    const frame = (): string[] => {
        sequence.length = 0;
        s.frame();
        return [...sequence];
    };
    return { ...s, add, frame };
}

describe('Integração — ciclo de vida dos Flows', () => {
    it('slot obrigatório sem recurso: pending e sem gravação; grava no quadro em que o recurso existe', async () => {
        const s = await scene();
        s.add('Free', 'forward');
        const waiting = s.add('NeedsCam', 'forward', 0, true);
        expect(s.frame()).toEqual(['Free']);
        expect(waiting.lifecycle).toBe('pending');
        s.scene.world.insert(new ProbeCam());
        expect(s.frame()).toEqual(['Free', 'NeedsCam']);
        expect(waiting.lifecycle).toBe('ready');
    });

    it('a ordem sai das dependências; sem relação, o desempate fixo — a prioridade não ordena (spec 043)', async () => {
        const s = await scene();
        s.add('B', 'forward', 0);
        s.add('A', 'forward', 10, false, [use.pool('X')]);
        s.add('C', 'forward', 5);
        s.add('D', 'forward', 0, false, [use.pool('X', { access: 'write' })]);
        // D escreve o que A lê; o resto pelo `type`.
        expect(s.frame()).toEqual(['B', 'C', 'D', 'A']);
        // Por rótulo, na ordem de registro (não é a ordem do quadro).
        expect(s.scene.flows.flowsInPhase('forward').map((f) => f.type)).toEqual([
            'B',
            'A',
            'C',
            'D',
        ]);
    });

    it('frameComplete emitido mesmo sem nenhum Flow pronto', async () => {
        const s = await scene();
        s.add('Waiting', 'forward', 0, true);
        let completed = 0;
        s.scene.events.on('frameComplete', () => {
            completed++;
        });
        expect(s.frame()).toEqual([]);
        expect(completed).toBe(1);
    });

    it('sem dependência entre eles, o rótulo de fase desempata (physics → transform → shadow → forward → post → ui)', async () => {
        const s = await scene();
        s.add('UI', 'ui');
        s.add('Phys', 'physics');
        s.add('Post', 'post');
        s.add('Shdw', 'shadow');
        s.add('Xf', 'transform');
        s.add('Fwd', 'forward');
        expect(s.frame()).toEqual(['Phys', 'Xf', 'Shdw', 'Fwd', 'Post', 'UI']);
    });
});

describe('Integração — a espera e a leitura de volta pela tabela de transições', () => {
    async function waiting(frames: number) {
        const s = await probeScene();
        // O núcleo de contagem não lê de volta: a leitura devolve o staging zerado.
        s.counting.core.readback = () => Promise.resolve(new ArrayBuffer(64));
        const cam = new ProbeCam();
        s.scene.world.insert(cam);
        const registration = s.scene.flows.register(() => new WaitingFlow(frames), {
            type: 'Waiting',
            phase: 'forward',
        });
        return { ...s, cam, registration, flow: registration.flow! };
    }

    it('`ctx.timer(n)`: `timerElapsed` chega n quadros do relógio da cena depois, uma vez', async () => {
        const s = await waiting(3);
        // Pedida antes do primeiro quadro: vence no terceiro.
        s.frame();
        s.frame();
        expect(s.flow.state).toBe('waiting');
        expect(s.flow.seen).toEqual([]);
        s.frame();
        expect(s.flow.seen).toEqual(['timerElapsed']);
        expect(s.flow.state).toBe('reading');
        for (let i = 0; i < 8; i++) s.frame();
        expect(s.flow.seen.filter((e) => e === 'timerElapsed')).toHaveLength(1);
    });

    it('`ctx.read`: a leitura chega como `readDelivered`, com o descritor pedido', async () => {
        const s = await waiting(1);
        for (let i = 0; i < 3; i++) s.frame();
        expect(s.flow.state).toBe('reading');
        await vi.waitFor(() => {
            expect(s.flow.state).toBe('done');
        });
        expect(s.flow.seen).toEqual(['timerElapsed', 'readDelivered']);
        expect(s.flow.delivered?.descId).toBe('cam');
    });

    it('Flow descartado com a espera pendente: nada é entregue', async () => {
        const s = await waiting(2);
        s.frame();
        s.scene.flows.unregister(s.registration);
        for (let i = 0; i < 6; i++) s.frame();
        expect(s.flow.seen).toEqual([]);
    });
});

describe('Integração — eventos da C2 com o Flow pronto', () => {
    async function probeReady(options: ConstructorParameters<typeof ProbeFlow>[1] = {}) {
        const s = await probeScene();
        const reg = s.scene.flows.register(() => new ProbeFlow(probeParams, options), {
            type: 'probe',
            phase: 'physics',
            bodyType: 'ProbeBody',
        });
        s.scene.world.insert(new ProbeCam());
        s.scene.world.insert(new ProbeBody());
        s.frame();
        return { ...s, probe: reg.flow! };
    }

    it('slots não resolvidos: o Flow não está ativo no ExecutionSystem', async () => {
        const s = await scene();
        const waiting = s.add('NeedsCam', 'forward', 0, true);
        s.frame();
        expect(s.scene.executionSystem.isActive(waiting)).toBe(false);
        s.scene.world.insert(new ProbeCam());
        s.frame();
        expect(s.scene.executionSystem.isActive(waiting)).toBe(true);
    });

    it('bindGroupReplaced em ready: o Flow segue pronto (sem preparing) e grava com o grupo novo', async () => {
        const s = await probeReady();
        const before = s.probe.events.length;
        const lifecycles: string[] = [];
        s.scene.events.on('flowSuspended', () => lifecycles.push('suspended'));
        for (let i = 0; i < 500; i++) s.scene.world.insert(new ProbeBody());
        s.frame();
        const replaced = s.probe.events.slice(before).filter((e) => e.type === 'bindGroupReplaced');
        expect(replaced.length).toBeGreaterThan(0);
        expect(lifecycles).toEqual([]);
        expect(s.probe.lifecycle).toBe('ready');
        expect(s.probe.dispatched.at(-1)).toBe(501);
        const last = replaced.at(-1)!;
        expect(last.type === 'bindGroupReplaced' && last.newSpec).not.toBe(
            last.type === 'bindGroupReplaced' && last.oldSpec,
        );
    });

    it('fornecedor sem resolver: o pipeline espera sem ligar binding vazio; registrado o resolver, fica pronto', async () => {
        const counting = countingCore();
        const s = createScene({ core: counting.core });
        await s.initialize();
        let flow: ProbeFlow | undefined;
        s.flows.register(
            () => {
                flow = new ProbeFlow(probeParams);
                return flow;
            },
            { type: 'probe', phase: 'physics', bodyType: 'ProbeBody' },
        );
        s.world.insert(new ProbeCam());
        // Sem o resolver 'ProbeCam' (a cena não o registra): nada de erro, nada de bind group.
        expect(() => {
            s.world.insert(new ProbeBody());
            s.events.emit('frameTick', { dt: 1 / 60, realDt: 1 / 60, elapsed: 1 / 60, frame: 1 });
        }).not.toThrow();
        expect(flow!.lifecycle).not.toBe('ready');
        expect(flow!.dispatched).toEqual([]);
        expect(counting.stats().creates.get('bindgroup') ?? 0).toBe(0);
        s.consumers.register(new SingletonResolver(ProbeCamSchema, 'cam'));
        s.world.insert(new ProbeBody());
        s.events.emit('frameTick', { dt: 1 / 60, realDt: 1 / 60, elapsed: 2 / 60, frame: 2 });
        expect(flow!.lifecycle).toBe('ready');
        expect(flow!.dispatched).toEqual([2]);
    });

    it('pipeline com verify: compilador conferido antes; rejeitado não fica pronto, avisa o Flow e a cena uma vez', async () => {
        const s = await probeScene();
        const shaderMessages = vi.mocked(s.counting.core.shaderMessages);
        const range = composeWgsl(probeShader).ranges.get('probe')!;
        // Erro na 6ª linha do módulo (o código de fora começa na 2ª: `codeLine` desconta 1).
        const errorLine = range.first + 5;
        shaderMessages.mockResolvedValue([
            { type: 'error', message: "unresolved identifier 'nada'", line: errorLine, column: 3 },
        ]);
        const impl = {
            point: { name: 'probe' },
            module: probeShader,
            revision: 0,
            codeLine: (line: number) => line - 1,
        } as unknown as PointImplementation;
        const reg = s.scene.flows.register(
            () =>
                new ProbeFlow(probeParams, {
                    pipelines: [probePipeline({ verify: true, extensions: [impl] })],
                    transitions: {
                        '*': {
                            slotsResolved: 'ignore',
                            pipelinesCompiled: 'ignore',
                            pipelineRejected: {
                                to: 'idle',
                                run: (e) =>
                                    rejected.push(e.type === 'pipelineRejected' ? e.pipeline : ''),
                            },
                        },
                    },
                }),
            { type: 'probe', phase: 'physics', bodyType: 'ProbeBody' },
        );
        const rejected: string[] = [];
        const announced: ExtensionRejectedPayload[] = [];
        s.scene.events.on('extensionRejected', (e) => announced.push(e));
        s.scene.world.insert(new ProbeCam());
        s.scene.world.insert(new ProbeBody());
        s.frame();
        await Promise.resolve();
        await Promise.resolve();
        s.frame();
        s.frame();
        expect(shaderMessages).toHaveBeenCalledTimes(1);
        expect(reg.flow!.lifecycle).not.toBe('ready');
        expect(rejected).toEqual(['main']);
        expect(announced).toHaveLength(1);
        expect(announced[0]).toMatchObject({
            point: 'probe',
            resource: impl,
            revision: 0,
            message: "unresolved identifier 'nada'",
            line: 5,
            pipeline: 'main',
        });
        expect(s.counting.stats().creates.get('pipeline/compute') ?? 0).toBe(0);
    });

    it('pipeline com verify aceito: compila em segundo plano e entra no quadro', async () => {
        // Outro fonte: a conferência é memorizada por shader montado (o do teste anterior foi rejeitado).
        const accepted = wgslModule({
            ...probeShader,
            name: 'probe_accepted',
            source: `${probeShader.source}\n// aceito`,
        });
        const s = await probeReady({
            pipelines: [probePipeline({ verify: true, shader: accepted })],
        });
        expect(s.probe.lifecycle).not.toBe('ready');
        for (let i = 0; i < 4; i++) await Promise.resolve();
        s.frame();
        expect(s.probe.lifecycle).toBe('ready');
        expect(s.probe.dispatched).toEqual([1]);
    });

    it('pipeline assíncrono: o Flow só entra no quadro depois de compilado', async () => {
        const s = await probeReady({ pipelines: [probePipeline({ preferAsync: true })] });
        expect(s.probe.dispatched).toEqual([]);
        expect(s.probe.lifecycle).not.toBe('ready');
        await Promise.resolve();
        await Promise.resolve();
        s.frame();
        expect(s.probe.lifecycle).toBe('ready');
        expect(s.probe.dispatched).toEqual([1]);
        expect(s.probe.events.map((e) => e.type)).toContain('pipelinesCompiled');
    });
});
