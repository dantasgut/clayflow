import type { EngineCore } from '../../core/contracts/index';
import { watchDirectory, type DirectoryAccess } from './FlowDirectoryView';
import type { ResourceDirectory } from '../contracts/ResourceDirectory';
import type { EventBus, Unsubscribe } from '../events/EventBus';
import type { FrameOrderInversion } from '../events/EventMap';
import type { World } from '../world/World';
import { type Flow } from './Flow';
import { PHASE_ORDER, type Phase } from './Phase';
import type { FrameAccess, FrameDatum } from './frameAccess';

/** O que uma factory recebe para construir o Flow. */
export interface FlowContext {
    /** Core da cena (criação dos recursos privados do Flow). */
    readonly core: EngineCore;
    /** World da cena. */
    readonly world: World;
    /** Objetos de GPU alocados pela C2 (buffers dos Resources, pools). */
    readonly resources: ResourceDirectory;
    /** EventBus da cena. */
    readonly events: EventBus;
    /** Tipo de corpo (chave do pool) da instância, nos registros com `bodyType`. */
    readonly bodyType?: string;
}

/** Construtor de um Flow, chamado pela C2 quando o Flow é necessário. */
export type FlowFactory<F extends Flow = Flow> = (ctx: FlowContext) => F;

/** Opções de registro (a ordem do quadro e a seleção vêm daqui, não do Flow). */
export interface RegisterOptions {
    /** Nome do estágio (único na fase). */
    readonly type: string;
    /** Fase do quadro em que o Flow grava. */
    readonly phase: Phase;
    /**
     * Chave do pool atendido (`schema.name`, ou `schema.name:algoritmo` com `FlowDescriptor`). Com `bodyType`, a C2
     * instancia o Flow quando o pool passa a existir (primeiro corpo), uma instância por `bodyType`; sem `bodyType`,
     * o Flow é instanciado no registro.
     */
    readonly bodyType?: string;
    /** Maior roda antes na fase e vence na seleção do `bodyType`. Default 0. */
    readonly priority?: number;
}

/** Um estágio na ordem do quadro pelas dependências (spec 043): o que ele é e o que lê e escreve. */
export interface FrameNode {
    /** O `type` do Flow. */
    readonly type: string;
    /** O `bodyType` do registro, quando há. */
    readonly bodyType?: string;
    /** O rótulo de fase: agrupa a medição e desempata estágios sem relação entre si. */
    readonly phase: Phase;
    /** Tudo o que o estágio lê e escreve. */
    readonly accesses: readonly FrameAccess[];
}

/** Uma dependência: `to` roda depois de `from` por causa de `datum`. */
export interface FrameEdge {
    /** Quem escreve o dado (ou quem o escreve antes). */
    readonly from: FrameNode;
    /** Quem o lê (ou quem o escreve depois). */
    readonly to: FrameNode;
    /** O dado que liga os dois. */
    readonly datum: FrameDatum;
}

/** Uma leitura deste quadro de um dado que só a GPU escreve e que nenhum estágio presente escreve. */
export interface FrameMissing {
    /** Quem lê. */
    readonly reader: FrameNode;
    /** O dado sem escritor. */
    readonly datum: FrameDatum;
}

/** Dois estágios que escrevem o mesmo dado no quadro sem dizer a sequência entre si. */
export interface FrameConflict {
    /** Os dois escritores, na ordem do desempate. */
    readonly writers: readonly [FrameNode, FrameNode];
    /** O dado. */
    readonly datum: FrameDatum;
}

/** Como o grafo trata as declarações que não fecham. */
export interface FrameGraphOptions {
    /** Os dados que só a GPU escreve: a leitura de um deles sem escritor presente entra em `missing`. */
    readonly gpuOnly?: ReadonlySet<FrameDatum>;
    /**
     * Em vez de recusar no primeiro par de escritores sem sequência, junta todos em `conflicts` e ordena o resto — para
     * o diagnóstico de uma cena inteira. O ciclo também não é recusado: sai descrito em `cycle`, sem a ordem.
     */
    readonly collectConflicts?: boolean;
}

/** O grafo do quadro: os estágios, as dependências e a ordem que sai delas. */
export interface FrameGraph {
    /** Os estágios, como foram dados. */
    readonly nodes: readonly FrameNode[];
    /** As dependências. */
    readonly edges: readonly FrameEdge[];
    /** A ordem do quadro: todo estágio depois dos que escrevem o que ele lê neste quadro. */
    readonly order: readonly FrameNode[];
    /** As leituras sem escritor (aviso, não erro: a cena pode não ter o escritor). */
    readonly missing: readonly FrameMissing[];
    /** Os escritores sem sequência entre si (só com `collectConflicts`; sem ele o grafo os recusa). */
    readonly conflicts: readonly FrameConflict[];
    /** O ciclo das declarações (só com `collectConflicts`; sem ele o grafo o recusa): a ordem sai vazia. */
    readonly cycle?: string;
}

/** O que o grafo recusa. */
export type FrameGraphErrorCode = 'cycle' | 'unordered-writers';

/** Erro de montagem do grafo do quadro: nomeia os estágios e o dado. */
export class FrameGraphError extends Error {
    /**
     * @param code O que foi recusado.
     * @param flows Os estágios envolvidos (o `type`, com o `bodyType` entre colchetes quando há).
     * @param data Os dados envolvidos.
     */
    constructor(
        readonly code: FrameGraphErrorCode,
        readonly flows: readonly string[],
        readonly data: readonly FrameDatum[],
        message: string,
    ) {
        super(message);
        this.name = 'FrameGraphError';
    }
}

/** O nome de um estágio nas mensagens. */
export function frameNodeName(node: FrameNode): string {
    return node.bodyType === undefined ? node.type : `${node.type}[${node.bodyType}]`;
}

/** O desempate fixo entre estágios sem relação: o rótulo de fase, o `type`, o `bodyType`. */
function compareNodes(a: FrameNode, b: FrameNode): number {
    const phase = PHASE_ORDER.indexOf(a.phase) - PHASE_ORDER.indexOf(b.phase);
    if (phase !== 0) return phase;
    if (a.type !== b.type) return a.type < b.type ? -1 : 1;
    const ab = a.bodyType ?? '';
    const bb = b.bodyType ?? '';
    return ab === bb ? 0 : ab < bb ? -1 : 1;
}

const writes = (a: FrameAccess): boolean => a.lag === 0 && a.access !== 'read';
const readsOnly = (a: FrameAccess): boolean => a.lag === 0 && a.access === 'read';

/** Os acessos deste quadro de cada dado, por estágio (um estágio com vários acessos ao mesmo dado conta o mais forte). */
interface DatumUse {
    readonly node: FrameNode;
    readonly access: FrameAccess;
}

function usesByDatum(nodes: readonly FrameNode[]): Map<FrameDatum, DatumUse[]> {
    const out = new Map<FrameDatum, DatumUse[]>();
    for (const node of nodes) {
        const strongest = new Map<FrameDatum, FrameAccess>();
        for (const access of node.accesses) {
            if (access.lag !== 0) continue;
            const seen = strongest.get(access.datum);
            if (seen === undefined) {
                strongest.set(access.datum, access);
                continue;
            }
            // Escrever vence ler; entre duas escritas, junta os `after` e fica com o alcance maior.
            if (seen.access === 'read' && access.access !== 'read') {
                strongest.set(access.datum, access);
            } else if (seen.access !== 'read' && access.access !== 'read') {
                strongest.set(access.datum, {
                    ...seen,
                    access: 'readWrite',
                    after: [...new Set([...seen.after, ...access.after])],
                    scope: seen.scope === 'all' || access.scope === 'all' ? 'all' : seen.scope,
                });
            }
        }
        for (const [datum, access] of strongest) {
            let list = out.get(datum);
            if (list === undefined) out.set(datum, (list = []));
            list.push({ node, access });
        }
    }
    return out;
}

/**
 * Monta o grafo do quadro e a ordem dele (spec 043). Para cada dado lido ou escrito neste quadro (atraso 0): quem o
 * escreve vem antes de quem só o lê; entre dois que o escrevem, vale o `after` declarado — e dois escritores do dado
 * inteiro (ou um do dado inteiro e um de parte dele) sem sequência entre si são recusados. A leitura com atraso ≥ 1
 * não cria dependência. A ordem entre estágios sem relação é fixa (o rótulo de fase, o `type`, o `bodyType`) e não
 * depende da ordem em que os estágios são dados.
 *
 * @param nodes Os estágios prontos.
 * @param options Os dados que só a GPU escreve e o modo de diagnóstico.
 * @throws FrameGraphError `unordered-writers` (sem `collectConflicts`) ou `cycle`, nomeando os estágios e os dados.
 */
export function buildFrameGraph(
    nodes: readonly FrameNode[],
    options: FrameGraphOptions = {},
): FrameGraph {
    const gpuOnly = options.gpuOnly ?? new Set<FrameDatum>();
    const sorted = [...nodes].sort(compareNodes);
    const edges: FrameEdge[] = [];
    const missing: FrameMissing[] = [];
    const conflicts: FrameConflict[] = [];
    const seen = new Set<string>();
    const index = new Map<FrameNode, number>(sorted.map((n, i) => [n, i]));
    const link = (from: FrameNode, to: FrameNode, datum: FrameDatum): void => {
        if (from === to) return;
        const key = `${index.get(from)!}>${index.get(to)!}>${datum}`;
        if (seen.has(key)) return;
        seen.add(key);
        edges.push({ from, to, datum });
    };
    const byDatum = usesByDatum(sorted);
    for (const datum of [...byDatum.keys()].sort()) {
        const uses = byDatum.get(datum)!;
        const writers = uses.filter((u) => writes(u.access));
        const readers = uses.filter((u) => readsOnly(u.access));
        // A sequência declarada entre os escritores (`after` nomeia o `type` de quem escreve antes).
        const before = new Map<FrameNode, Set<FrameNode>>(writers.map((w) => [w.node, new Set()]));
        for (const w of writers) {
            for (const type of w.access.after) {
                for (const other of sorted) {
                    if (other.type !== type || other === w.node) continue;
                    link(other, w.node, datum);
                    if (before.has(other)) before.get(w.node)!.add(other);
                }
            }
        }
        // O fecho transitivo: quem vem antes de quem, entre os escritores deste dado.
        const reaches = (from: FrameNode, to: FrameNode, guard = new Set<FrameNode>()): boolean => {
            if (guard.has(to)) return false;
            guard.add(to);
            for (const prior of before.get(to) ?? []) {
                if (prior === from || reaches(from, prior, guard)) return true;
            }
            return false;
        };
        for (let i = 0; i < writers.length; i++) {
            for (let j = i + 1; j < writers.length; j++) {
                const a = writers[i]!;
                const b = writers[j]!;
                // Dois escritores de partes (entidades ou corpos) não se sobrepõem.
                if (a.access.scope !== 'all' && b.access.scope !== 'all') continue;
                if (reaches(a.node, b.node) || reaches(b.node, a.node)) continue;
                if (options.collectConflicts === true) {
                    conflicts.push({ writers: [a.node, b.node], datum });
                    continue;
                }
                const names = [frameNodeName(a.node), frameNodeName(b.node)];
                throw new FrameGraphError(
                    'unordered-writers',
                    names,
                    [datum],
                    `Grafo do quadro: '${names[0]}' e '${names[1]}' escrevem '${datum}' no mesmo quadro sem dizer a `
                        + `sequência — declare 'after' em um dos dois.`,
                );
            }
        }
        for (const r of readers) {
            if (writers.length === 0) {
                if (gpuOnly.has(datum)) missing.push({ reader: r.node, datum });
                continue;
            }
            // Sem `after`, o leitor lê o dado pronto: vem depois de todos os escritores. Com `after`, lê o estado que
            // os escritores nomeados deixam (a profundidade dos opacos, antes de o vidro ser composto): vem depois deles
            // e antes de quem escreve por cima. Uma leitura de alcance `entities` não é a do dado inteiro:
            // os outros estágios escrevem só nas entidades deles: quem lê só as suas não depende deles.
            const reach = writers.filter(
                (w) => r.access.scope === 'all' || w.access.scope === 'all',
            );
            // O valor do quadro anterior num dado sem série: o leitor vem antes de quem o escreve.
            if (r.access.previous) {
                for (const w of reach) link(r.node, w.node, datum);
                continue;
            }
            const after = r.access.after;
            if (after.length === 0) {
                for (const w of reach) link(w.node, r.node, datum);
                continue;
            }
            const named = reach.filter((w) => after.includes(w.node.type));
            for (const w of named) link(w.node, r.node, datum);
            for (const w of reach) {
                if (named.includes(w)) continue;
                // Quem escreve por cima do estado lido: vem depois de um escritor nomeado — presente na cena ou não.
                const over =
                    named.some((n) => reaches(n.node, w.node))
                    || w.access.after.some((type) => after.includes(type));
                if (over) link(r.node, w.node, datum);
            }
        }
    }
    if (options.collectConflicts !== true) {
        return { nodes, edges, order: orderOf(sorted, edges), missing, conflicts };
    }
    // Em diagnóstico o ciclo não esconde as dependências: elas saem sem a ordem, com o ciclo descrito.
    try {
        return { nodes, edges, order: orderOf(sorted, edges), missing, conflicts };
    } catch (e) {
        if (!(e instanceof FrameGraphError)) throw e;
        return { nodes, edges, order: [], missing, conflicts, cycle: e.message };
    }
}

/** A ordenação topológica (Kahn), tirando a cada passo o primeiro estágio livre pelo desempate fixo. */
function orderOf(sorted: readonly FrameNode[], edges: readonly FrameEdge[]): FrameNode[] {
    const pending = new Map<FrameNode, number>(sorted.map((n) => [n, 0]));
    const next = new Map<FrameNode, FrameEdge[]>();
    const pairs = new Set<string>();
    const index = new Map<FrameNode, number>(sorted.map((n, i) => [n, i]));
    for (const e of edges) {
        const pair = `${index.get(e.from)!}>${index.get(e.to)!}`;
        if (pairs.has(pair)) continue;
        pairs.add(pair);
        pending.set(e.to, pending.get(e.to)! + 1);
        let list = next.get(e.from);
        if (list === undefined) next.set(e.from, (list = []));
        list.push(e);
    }
    const order: FrameNode[] = [];
    const done = new Set<FrameNode>();
    while (order.length < sorted.length) {
        // `sorted` já está no desempate: o primeiro livre é o próximo.
        const free = sorted.find((n) => !done.has(n) && pending.get(n) === 0);
        if (free === undefined) throw cycleError(sorted, edges, done);
        done.add(free);
        order.push(free);
        for (const e of next.get(free) ?? []) pending.set(e.to, pending.get(e.to)! - 1);
    }
    return order;
}

/** O erro de ciclo: um caminho fechado entre os estágios que sobraram, com o dado de cada passo. */
function cycleError(
    sorted: readonly FrameNode[],
    edges: readonly FrameEdge[],
    done: ReadonlySet<FrameNode>,
): FrameGraphError {
    const left = sorted.filter((n) => !done.has(n));
    // Todo estágio que sobrou tem alguma aresta de entrada vinda de outro que sobrou: andar para trás fecha um ciclo.
    const into = (n: FrameNode): FrameEdge => edges.find((e) => e.to === n && !done.has(e.from))!;
    const path: FrameEdge[] = [];
    const visited = new Map<FrameNode, number>();
    let at = left[0]!;
    while (!visited.has(at)) {
        visited.set(at, path.length);
        const e = into(at);
        path.push(e);
        at = e.from;
    }
    const cycle = path.slice(visited.get(at)!).reverse();
    const flows = cycle.map((e) => frameNodeName(e.from));
    const data = cycle.map((e) => e.datum);
    const steps = cycle
        .map((e) => `'${frameNodeName(e.from)}' → '${frameNodeName(e.to)}' por '${e.datum}'`)
        .join('; ');
    return new FrameGraphError(
        'cycle',
        flows,
        data,
        `Grafo do quadro: ciclo de dependências — ${steps}.`,
    );
}

/** Erro de registro: `type` repetido na fase, `bodyType` vazio. */
export class FlowRegistrationError extends Error {
    /** Nome do erro (`'FlowRegistrationError'`). */
    override readonly name = 'FlowRegistrationError';
}

/** Quem aloca os Flows (o `ResourceSystem` da cena). */
export interface FlowAllocator {
    /** Resolve slots, prepara pipelines e emite `flowReady` quando o Flow fica pronto. */
    ensureFlowAllocated(flow: Flow, options: RegisterOptions): void;
    /** Libera o que a C2 criou para o Flow e o descarta. */
    releaseFlow(flow: Flow): void;
    /** O pool já existe? */
    hasPool(poolKey: string): boolean;
    /**
     * O Flow pediu um dado ao diretório de recursos (spec 043): a C2 confere o pedido contra o que ele declarou que lê
     * e escreve.
     */
    flowAccessed?(flow: Flow, access: DirectoryAccess): void;
    /** O que o Flow lê e escreve (spec 043): dos shaders dos pipelines dele, dos slots e de `Flow.uses`. */
    flowAccesses?(flow: Flow): readonly FrameAccess[];
    /** Os pedidos ao diretório de um dado que o estágio não declarou, desde o começo da cena: `estágio → dado`. */
    undeclaredAccesses?(): readonly string[];
}

/** Contexto e alocador da cena, ligados na criação da cena. */
export interface FlowRegistryHost {
    /** Contexto passado às factories (sem `bodyType`, que vem do registro). */
    readonly context: Omit<FlowContext, 'bodyType'>;
    /** Quem aloca as instâncias (`ResourceSystem`). */
    readonly allocator: FlowAllocator;
}

/** Um registro (factory + opções) e a instância corrente, quando existe. */
export interface FlowRegistration<F extends Flow = Flow> {
    /** Opções do registro, com `priority` resolvida (0 por padrão). */
    readonly options: Required<Omit<RegisterOptions, 'bodyType'>> & {
        /** Chave do pool atendido, quando o registro é por tipo de corpo. */
        readonly bodyType?: string;
    };
    /** Factory registrada. */
    readonly factory: FlowFactory<F>;
    /** Instância atual (sem `bodyType`: desde o registro; com `bodyType`: quando o pool existe e o registro vence). */
    readonly flow: F | undefined;
    /** Substituição explícita do `bodyType` (`override`), que vence a prioridade. */
    readonly override: boolean;
}

interface MutableRegistration extends FlowRegistration {
    flow: Flow | undefined;
    readonly order: number;
}

/**
 * Registro dos estágios da cena, por factory. A ordem do quadro em uso é a regra única do documento: fases fixas
 * (`PHASE_ORDER`); dentro da fase, `priority` decrescente; empate pela ordem de registro. A seleção do Flow de um tipo
 * de corpo segue a mesma regra: `override` → maior `priority` → último registrado.
 *
 * O registro também ordena os estágios prontos pelo que cada um lê e escreve (spec 043, `frameGraph`): quem escreve um
 * dado antes de quem o lê no mesmo quadro. Enquanto a gravação não troca para essa ordem, ele a compara com a em uso e
 * anuncia o que falta declarar (`frameGraphDiagnosed`).
 *
 * Registros com `bodyType` não instanciam nada até o pool existir; a C2 (`ResourceSystem`) emite `poolCreated` e o
 * registro instancia o vencedor, que é alocado (`ensureFlowAllocated`) e só entra no quadro depois de `flowReady`.
 */
export class FlowRegistry {
    private readonly registrations: MutableRegistration[] = [];
    private readonly subscriptions: Unsubscribe[] = [];
    private order = 0;
    /**
     * A ordem pelas dependências espera ser refeita: um Flow ficou pronto, foi suspenso ou saiu, ou mudou o que lê e
     * escreve. Refeita em `refreshFrameOrder`, só então — nunca por quadro.
     */
    private frameDirty = true;
    private frameEpoch = 0;
    private frame: FrameGraph | undefined;

    constructor(private readonly host?: FlowRegistryHost) {
        if (host !== undefined) {
            this.subscriptions.push(
                host.context.events.on('poolCreated', (e) => {
                    this.refreshBodyType(e.poolKey);
                }),
            );
            const stale = (): void => {
                this.frameDirty = true;
            };
            this.subscriptions.push(
                host.context.events.on('flowReady', stale),
                host.context.events.on('flowSuspended', stale),
                host.context.events.on('flowAccessesChanged', stale),
            );
        }
    }

    /**
     * Registra uma factory. Sem `bodyType`, instancia e aloca agora; com `bodyType`, instancia quando o pool existir
     * e o registro vencer a seleção.
     * @throws FlowRegistrationError se `type` já está registrado na fase ou `bodyType` é vazio.
     */
    register<F extends Flow>(
        factory: FlowFactory<F>,
        options: RegisterOptions,
    ): FlowRegistration<F> {
        return this.add(factory, options, false) as FlowRegistration<F>;
    }

    /**
     * Substitui o Flow de `bodyType`: o registro vence a prioridade dos demais para esse tipo de corpo.
     */
    override<F extends Flow>(
        bodyType: string,
        factory: FlowFactory<F>,
        options: Omit<RegisterOptions, 'bodyType'>,
    ): FlowRegistration<F> {
        return this.add(factory, { ...options, bodyType }, true) as FlowRegistration<F>;
    }

    /**
     * Remove um registro: descarta a instância (objetos de GPU, inscrições, compilação em
     * curso) e, para `bodyType`, instancia o próximo vencedor. Devolve `false` se não estava registrado.
     */
    unregister(registration: FlowRegistration): boolean {
        const index = this.registrations.indexOf(registration as MutableRegistration);
        if (index < 0) return false;
        const reg = this.registrations[index]!;
        this.registrations.splice(index, 1);
        this.release(reg);
        if (reg.options.bodyType !== undefined) this.refreshBodyType(reg.options.bodyType);
        return true;
    }

    /** Registro que atende `bodyType`: override → maior prioridade → último registrado. */
    resolve(bodyType: string): FlowRegistration | undefined {
        let best: MutableRegistration | undefined;
        for (const reg of this.registrations) {
            if (reg.options.bodyType !== bodyType) continue;
            if (best === undefined || this.beats(reg, best)) best = reg;
        }
        return best;
    }

    /** Todos os registros, na ordem de registro. */
    allRegistrations(): readonly FlowRegistration[] {
        return [...this.registrations];
    }

    /** Instâncias existentes na fase, na ordem do quadro. */
    flowsInPhase(phase: Phase): readonly Flow[] {
        const entries: { flow: Flow; priority: number; order: number }[] = [];
        for (const reg of this.registrations) {
            if (reg.options.phase !== phase || reg.flow === undefined) continue;
            entries.push({ flow: reg.flow, priority: reg.options.priority, order: reg.order });
        }
        entries.sort((a, b) => b.priority - a.priority || a.order - b.order);
        return entries.map((e) => e.flow);
    }

    /** Ordem fixa das fases. */
    phasesInOrder(): readonly Phase[] {
        return PHASE_ORDER;
    }

    /** Todos os estágios instanciados, na ordem do quadro. */
    *allFlows(): IterableIterator<Flow> {
        for (const phase of PHASE_ORDER) yield* this.flowsInPhase(phase);
    }

    /**
     * O grafo do quadro (spec 043): os estágios prontos, as dependências entre eles e a ordem que sai delas. Ausente
     * antes do primeiro `refreshFrameOrder` ou quando as declarações têm um ciclo.
     */
    frameGraph(): FrameGraph | undefined {
        return this.frame;
    }

    /**
     * Refaz a ordem pelas dependências, se algo mudou desde a última vez (um Flow pronto, suspenso ou fora, ou os
     * acessos de um deles), e anuncia o diagnóstico contra a ordem em uso (`frameGraphDiagnosed`): as dependências
     * declaradas que ela inverte, os escritores do mesmo dado sem sequência, as leituras sem escritor e os pedidos não
     * declarados. Chamado antes da gravação do quadro; sem mudança, não faz nada.
     */
    refreshFrameOrder(): void {
        const host = this.host;
        if (!this.frameDirty || host === undefined) return;
        this.frameDirty = false;
        const flows = this.readyNodes(host.allocator);
        const epoch = ++this.frameEpoch;
        let error: string | undefined;
        try {
            // Em diagnóstico até a gravação trocar para esta ordem: junta todos os escritores sem sequência.
            this.frame = buildFrameGraph([...flows.keys()], { collectConflicts: true });
        } catch (e) {
            if (!(e instanceof FrameGraphError)) throw e;
            this.frame = undefined;
            error = e.message;
        }
        const graph = this.frame;
        error ??= graph?.cycle;
        host.context.events.emit('frameGraphDiagnosed', {
            epoch,
            inversions: graph === undefined ? [] : this.inversionsOf(graph, flows),
            ...(error !== undefined ? { error } : {}),
            conflicts: (graph?.conflicts ?? []).map(
                (c) => `${c.writers.map(frameNodeName).join(' + ')}: ${c.datum}`,
            ),
            missing: (graph?.missing ?? []).map((m) => `${frameNodeName(m.reader)} ← ${m.datum}`),
            undeclared: host.allocator.undeclaredAccesses?.() ?? [],
        });
    }

    /** Os Flows prontos, cada um como um nó com o que lê e escreve. */
    private readyNodes(allocator: FlowAllocator): Map<FrameNode, Flow> {
        const flows = new Map<FrameNode, Flow>();
        for (const reg of this.registrations) {
            const flow = reg.flow;
            if (flow?.lifecycle !== 'ready') continue;
            const bodyType = reg.options.bodyType;
            flows.set(
                {
                    type: flow.type,
                    ...(bodyType !== undefined ? { bodyType } : {}),
                    phase: reg.options.phase,
                    accesses: allocator.flowAccesses?.(flow) ?? [],
                },
                flow,
            );
        }
        return flows;
    }

    /** As dependências do grafo que a ordem em uso (fase, prioridade, registro) grava ao contrário. */
    private inversionsOf(
        graph: FrameGraph,
        flows: ReadonlyMap<FrameNode, Flow>,
    ): FrameOrderInversion[] {
        const position = new Map<Flow | undefined, number>();
        for (const flow of this.allFlows()) position.set(flow, position.size);
        const inversions: FrameOrderInversion[] = [];
        for (const edge of graph.edges) {
            const from = position.get(flows.get(edge.from));
            const to = position.get(flows.get(edge.to));
            if (from === undefined || to === undefined || from < to) continue;
            inversions.push({
                writer: frameNodeName(edge.from),
                reader: frameNodeName(edge.to),
                datum: edge.datum,
            });
        }
        return inversions;
    }

    /** Desregistra tudo e desfaz as inscrições (descarte da cena). */
    dispose(): void {
        for (const reg of [...this.registrations]) {
            this.registrations.splice(this.registrations.indexOf(reg), 1);
            this.release(reg);
        }
        for (const off of this.subscriptions) off();
        this.subscriptions.length = 0;
    }

    private add(
        factory: FlowFactory,
        options: RegisterOptions,
        override: boolean,
    ): FlowRegistration {
        if (options.bodyType?.length === 0) {
            throw new FlowRegistrationError(`FlowRegistry: '${options.type}' com bodyType vazio.`);
        }
        const clash = this.registrations.find(
            (r) =>
                r.options.type === options.type
                && r.options.phase === options.phase
                && r.options.bodyType === options.bodyType,
        );
        if (clash !== undefined) {
            throw new FlowRegistrationError(
                `FlowRegistry: '${options.type}' já registrado na fase '${options.phase}'${options.bodyType !== undefined ? ` para '${options.bodyType}'` : ''}.`,
            );
        }
        const reg: MutableRegistration = {
            options: {
                type: options.type,
                phase: options.phase,
                priority: options.priority ?? 0,
                ...(options.bodyType !== undefined ? { bodyType: options.bodyType } : {}),
            },
            factory,
            flow: undefined,
            override,
            order: this.order++,
        };
        this.registrations.push(reg);
        if (reg.options.bodyType === undefined) this.instantiate(reg);
        else this.refreshBodyType(reg.options.bodyType);
        return reg;
    }

    /** `a` vence `b` na seleção do bodyType. */
    private beats(a: MutableRegistration, b: MutableRegistration): boolean {
        if (a.override !== b.override) return a.override;
        if (a.options.priority !== b.options.priority)
            return a.options.priority > b.options.priority;
        return a.order > b.order;
    }

    /** Garante que só o vencedor de `bodyType` está instanciado, e só se o pool existe. */
    private refreshBodyType(bodyType: string): void {
        const host = this.host;
        if (host === undefined) return;
        const winner = this.resolve(bodyType) as MutableRegistration | undefined;
        for (const reg of this.registrations) {
            if (reg.options.bodyType === bodyType && reg !== winner && reg.flow !== undefined) {
                this.release(reg);
            }
        }
        if (winner !== undefined && winner.flow === undefined && host.allocator.hasPool(bodyType)) {
            this.instantiate(winner);
        }
    }

    private instantiate(reg: MutableRegistration): void {
        const host = this.host;
        if (host === undefined) {
            throw new FlowRegistrationError(
                `FlowRegistry: '${reg.options.type}' registrado sem cena (crie o registro por createScene).`,
            );
        }
        // O diretório que o estágio recebe avisa a C2 de cada dado que ele pede (spec 043). Os pedidos feitos dentro do
        // construtor, antes de o Flow existir, não têm a quem atribuir e passam.
        const watched: { flow: Flow | undefined } = { flow: undefined };
        const flow = reg.factory({
            ...host.context,
            resources: watchDirectory(host.context.resources, (access) => {
                if (watched.flow !== undefined) host.allocator.flowAccessed?.(watched.flow, access);
            }),
            ...(reg.options.bodyType !== undefined ? { bodyType: reg.options.bodyType } : {}),
        });
        watched.flow = flow;
        reg.flow = flow;
        host.allocator.ensureFlowAllocated(flow, reg.options);
    }

    private release(reg: MutableRegistration): void {
        if (reg.flow === undefined) return;
        const flow = reg.flow;
        reg.flow = undefined;
        this.host?.allocator.releaseFlow(flow);
    }
}
