import type { EngineCore, FrameGpuTiming } from '../../core/contracts/index';
import type { GpuFrameTimedPayload } from '../events/EventMap';
import type { EventBus, Unsubscribe } from '../events/EventBus';
import type { FlowRegistry } from '../flows/FlowRegistry';
import type { Flow } from '../flows/Flow';
import type { BoundFlow } from '../flows/FlowBinding';
import { isSubstepCoupler, isSubstepSolver, slotRange, substepSlots } from '../flows/Substeps';
import type { Frame } from '../contracts/gpu';

/**
 * ExecutionSystem grava o quadro: a cada `frameTick` emite `frameRecording` (a C2 envia os recursos sujos e
 * reconcilia os Flows), grava os Flows ativos por fase na ordem da regra única (fase → prioridade decrescente →
 * ordem de registro), faz `submit` e emite `frameComplete`.
 *
 * Os Flows ativos são os anunciados por `flowReady` (com o `BoundFlow` que o `dispatch` recebe) e ainda não
 * suspensos (`flowSuspended`); os eventos de domínio chegam a eles pela C2 (transições), não por aqui.
 *
 * Modo `captureErrors=true` envolve cada quadro em error scope GPU; erros viram `engineError` sem propagar.
 */
export class ExecutionSystem {
    private elapsed = 0;
    private lastFrameAt = 0;
    /**
     * Quando true, cada frame envolve record+submit em `core.withErrorScope('validation')`
     * e emite `engineError` em vez de propagar exception. GameLoop continua o próximo
     * frame normalmente. Ativado via `Application.create({ captureErrors: true })`.
     */
    captureErrors = false;
    private readonly subscriptions: Unsubscribe[];
    /** Flows prontos e o que o `dispatch` de cada um recebe. */
    private readonly active = new Map<Flow, BoundFlow>();

    constructor(
        private readonly core: EngineCore,
        private readonly events: EventBus,
        private readonly flows: FlowRegistry,
    ) {
        this.subscriptions = [
            this.events.on('frameTick', (e) => {
                this.onFrameTick(e.dt, e.elapsed);
            }),
            this.events.on('flowReady', (e) => {
                this.active.set(e.payload.flow, e.payload.bound);
            }),
            this.events.on('flowSuspended', (e) => {
                this.active.delete(e.payload.flow);
            }),
        ];
    }

    /** Desfaz as inscrições no EventBus (descarte da cena). */
    dispose(): void {
        for (const off of this.subscriptions) off();
        this.subscriptions.length = 0;
        this.active.clear();
    }

    /** O Flow está entre os ativos (anunciado por `flowReady` e não suspenso)? */
    isActive(flow: Flow): boolean {
        return this.active.has(flow);
    }

    private onFrameTick(dt: number, elapsed: number): void {
        this.elapsed = elapsed;
        // `dt` cobre o quadro inteiro de CPU: o envio dos dados alterados também conta.
        const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
        // Ordem explícita: dados sujos vão à GPU e os Flows são reconciliados antes de qualquer gravação.
        this.events.emit('frameRecording', { elapsed });
        // A ordem pelas dependências em dia (spec 043): refeita só se um Flow entrou, saiu ou mudou o que lê e escreve.
        this.flows.refreshFrameOrder();
        const recordAndSubmit = (): void => {
            this.core.record('frame', (frame) => {
                // Na ordem do grafo (spec 043). Um grupo de depuração por trecho seguido do mesmo rótulo de fase e um por
                // Flow (spec 034): nomeia o quadro nas capturas e dá o escopo dos tempos de GPU de cada passe.
                // Os que pararam no quadro (`ctx.idle()`) não são gravados; seguem no grafo.
                const flows = this.flows
                    .frameOrder()
                    .filter((flow) => this.active.has(flow) && !this.flows.isIdle(flow));
                // Os grupos de subpassos (spec 045, T051b): gravados inteiros na posição do primeiro membro.
                const groups = this.flows.substepGroups();
                const grouped = new Set<Flow>();
                for (const members of groups.values()) for (const m of members) grouped.add(m);
                for (let i = 0; i < flows.length; ) {
                    const phase = this.flows.phaseOf(flows[i]!) ?? 'forward';
                    let end = i + 1;
                    while (end < flows.length && this.flows.phaseOf(flows[end]!) === phase) end++;
                    const run = flows.slice(i, end);
                    frame.marker(phase, () => {
                        for (const flow of run) {
                            const members = groups.get(flow);
                            if (members !== undefined) {
                                this.recordSubsteps(frame, members);
                                continue;
                            }
                            if (grouped.has(flow)) continue;
                            const bound = this.active.get(flow)!;
                            frame.marker(flow.type, () => {
                                flow.dispatch(frame, bound);
                            });
                        }
                    });
                    i = end;
                }
            });
            this.core.submit();
        };
        if (this.captureErrors) {
            // Fire-and-forget: error capturado vira evento, GameLoop continua.
            void this.core.withErrorScope('validation', recordAndSubmit).catch((e: unknown) => {
                const message = e instanceof Error ? e.message : String(e);
                this.events.emit('engineError', { stage: 'frame', filter: 'validation', message });
            });
        } else {
            recordAndSubmit();
        }
        const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.lastFrameAt = finishedAt;
        this.events.emit('frameComplete', {
            timestamp: finishedAt,
            dt: finishedAt - start,
            elapsed: this.elapsed,
            stats: this.core.lastFrameStats(),
        });
        for (const timing of this.core.takeFrameTimings()) {
            this.events.emit('gpuFrameTimed', gpuFrameTimedOf(timing));
        }
        void dt;
    }

    /**
     * Um grupo de subpassos (spec 045, T051b): o começo de cada solver, depois as rodadas — em cada uma, a parte de cada
     * solver (os subpassos dele distribuídos pelas rodadas, na proporção) e cada acoplador. As rodadas são as do solver
     * com mais subpassos, até o teto (`substepSlots`). Os membros parados ou inativos no quadro ficam de fora.
     */
    private recordSubsteps(frame: Frame, members: readonly Flow[]): void {
        const live = members.filter((m) => this.active.has(m) && !this.flows.isIdle(m));
        const solvers = live.filter(isSubstepSolver);
        const couplers = live.filter(isSubstepCoupler);
        const counts = solvers.map((s) => s.substepCount(this.active.get(s)!));
        const slots = substepSlots(counts);
        if (slots === 0) return;
        solvers.forEach((s, j) => {
            if (counts[j] === 0) return;
            frame.marker(s.type, () => {
                s.recordBegin(frame, this.active.get(s)!);
            });
        });
        for (let k = 0; k < slots; k++) {
            // O acoplador antes dos solvers da rodada: ele corrige o que a rodada anterior deixou, e os solvers fecham
            // o quadro com as restrições deles aplicadas (a correção dele não fica para fora delas).
            for (const c of couplers) {
                frame.marker(c.type, () => {
                    c.recordCoupling(frame, this.active.get(c)!, slots);
                });
            }
            solvers.forEach((s, j) => {
                const [from, to] = slotRange(k, counts[j]!, slots);
                if (to === from) return;
                const bound = this.active.get(s)!;
                frame.marker(s.type, () => {
                    for (let i = from; i < to; i++) s.recordSubstep(frame, bound, i);
                });
            });
        }
    }

    /** Timestamp (ms) do último `frameComplete` emitido. Útil para sleep detection. */
    lastFrameTimestamp(): number {
        return this.lastFrameAt;
    }
}

/**
 * Agrega uma leitura de GPU pelos escopos da gravação (`fase/Flow/rótulo`): tempos por fase, por Flow e por passe, em
 * ms. Passes gravados fora dos grupos da C2 (ex.: cópias de crescimento de pool) entram em `outros`.
 */
export function gpuFrameTimedOf(timing: FrameGpuTiming): GpuFrameTimedPayload {
    const phasesMs: Record<string, number> = {};
    const flowsMs: Record<string, number> = {};
    const passesMs: Record<string, number> = {};
    for (const [path, ns] of Object.entries(timing.scopesNs)) {
        const ms = ns / 1e6;
        const parts = path.split('/');
        passesMs[path] = (passesMs[path] ?? 0) + ms;
        if (parts.length < 3) {
            phasesMs.outros = (phasesMs.outros ?? 0) + ms;
            continue;
        }
        const [phase, flow] = parts;
        phasesMs[phase!] = (phasesMs[phase!] ?? 0) + ms;
        flowsMs[flow!] = (flowsMs[flow!] ?? 0) + ms;
    }
    return {
        gpuFrame: timing.gpuFrame,
        totalMs: timing.gpuTimeMs,
        spanMs: timing.spanMs,
        phasesMs,
        flowsMs,
        passesMs,
    };
}
