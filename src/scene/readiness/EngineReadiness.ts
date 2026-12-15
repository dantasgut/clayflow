import type { EventBus } from '../events/EventBus';
import type { PendingWork } from '../events/EventMap';

/** Estado da prontidão. */
export type ReadinessState = 'preparing' | 'ready';

/**
 * Quadros seguidos com o mesmo binding sem fonte num Flow ativo até o aviso `consumerMissing` (2 s a 60 Hz): uma fonte
 * que chega por upload aparece em um ou dois quadros; uma que nunca chega é um consumidor sem resolvedor (H2).
 */
export const CONSUMER_MISSING_FRAMES = 120;

/**
 * Prontidão do motor (C2, spec 034): avaliada a cada quadro pela reconciliação dos Flows. `ready` quando nenhum Flow
 * ativo tem pipeline sem fonte, em conferência, compilando ou trocando; senão `preparing`, com a lista do que falta.
 * As transições saem como eventos (`enginePreparing`, `engineReady`); um binding sem fonte que persiste vira
 * `consumerMissing`, uma vez por Flow, pipeline e nome. A prontidão não bloqueia o quadro; o laço de quadros segura o
 * tempo da cena enquanto ela `holdsTime` (a simulação não anda com estágios pela metade — a colisão ainda compilando
 * deixaria a água atravessar as paredes); o `step()` manual não é afetado.
 */
export class EngineReadiness {
    private current: ReadinessState = 'preparing';
    private list: readonly PendingWork[] = [];
    private rev = 0;
    private evaluated = 0;
    /** Quadros seguidos de cada binding sem fonte (`flow/pipeline/name`). */
    private readonly waiting = new Map<string, number>();
    private readonly warned = new Set<string>();
    /** As conferências de criação em andamento (o escopo de erro do device; C7). */
    private readonly checks = new Set<Promise<unknown>>();
    /** Os pipelines do motor que não compilaram (`flow/pipeline` → a mensagem; C7). */
    private readonly failures = new Map<string, string>();

    constructor(private readonly events: EventBus) {}

    /** `ready` ou `preparing`. */
    get state(): ReadinessState {
        return this.current;
    }

    /** O que falta (vazio quando pronto). */
    get pending(): readonly PendingWork[] {
        return this.list;
    }

    /** Sobe a cada transição. */
    get revision(): number {
        return this.rev;
    }

    /**
     * O tempo da cena deve esperar: há trabalho que termina sozinho (conferência, compilação, troca, a cena assentando)
     * ou um binding sem fonte que ainda não foi dado como ausente (`consumerMissing`) — um consumidor sem resolvedor não
     * congela a cena para sempre.
     */
    get holdsTime(): boolean {
        return this.list.some(
            (p) =>
                p.reason !== 'waiting'
                || p.name === undefined
                || !this.warned.has(`${p.flow}/${p.pipeline}/${p.name}`),
        );
    }

    /** Quantas vezes foi avaliada (um por quadro gravado). */
    get evaluations(): number {
        return this.evaluated;
    }

    /**
     * Os pipelines que o device recusou na criação (o WGSL que não compila, o descritor inválido; C7): `Flow 'x',
     * pipeline 'y': mensagem`. O estágio fica sem rodar até o shader mudar; `whenReady` falha com esta lista.
     */
    get failed(): readonly string[] {
        return [...this.failures.entries()].map(([key, message]) => {
            const [flow, pipeline] = key.split('\u0000');
            return `Flow '${flow}', pipeline '${pipeline}': ${message}`;
        });
    }

    /** Uma conferência de criação começou: `settled()` espera por ela. */
    checking(check: Promise<unknown>): void {
        const done = check.then(
            () => undefined,
            () => undefined,
        );
        this.checks.add(done);
        void done.then(() => this.checks.delete(done));
    }

    /** O pipeline `pipeline` do Flow `flow` falhou na criação (`message`), ou voltou a valer (`undefined`). */
    failure(flow: string, pipeline: string, message: string | undefined): void {
        const key = `${flow}\u0000${pipeline}`;
        if (message === undefined) this.failures.delete(key);
        else this.failures.set(key, message);
    }

    /** Espera as conferências de criação em andamento (as que começarem enquanto espera também). */
    async settled(): Promise<void> {
        while (this.checks.size > 0) await Promise.all([...this.checks]);
    }

    /** Avalia com o que os Flows ainda esperam neste quadro e emite as transições. */
    update(pending: readonly PendingWork[]): void {
        this.evaluated++;
        this.list = pending;
        this.trackWaiting(pending);
        const next: ReadinessState = pending.length === 0 ? 'ready' : 'preparing';
        if (next === this.current && this.evaluated > 1) return;
        this.current = next;
        this.rev++;
        if (next === 'ready') this.events.emit('engineReady', { revision: this.rev });
        else this.events.emit('enginePreparing', { revision: this.rev, pending });
    }

    private trackWaiting(pending: readonly PendingWork[]): void {
        const seen = new Set<string>();
        for (const p of pending) {
            if (p.reason !== 'waiting' || p.name === undefined) continue;
            const key = `${p.flow}/${p.pipeline}/${p.name}`;
            seen.add(key);
            const frames = (this.waiting.get(key) ?? 0) + 1;
            this.waiting.set(key, frames);
            if (frames >= CONSUMER_MISSING_FRAMES && !this.warned.has(key)) {
                this.warned.add(key);
                this.events.emit('consumerMissing', {
                    flow: p.flow,
                    pipeline: p.pipeline,
                    name: p.name,
                });
            }
        }
        for (const key of [...this.waiting.keys()]) if (!seen.has(key)) this.waiting.delete(key);
    }
}
