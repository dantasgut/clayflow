import type { EngineCore } from '../../core/contracts/index';
import { watchDirectory, type DirectoryAccess } from './FlowDirectoryView';
import type { ResourceDirectory } from '../contracts/ResourceDirectory';
import type { EventBus, Unsubscribe } from '../events/EventBus';
import type { FrameGraphRejection } from '../events/EventMap';
import type { World } from '../world/World';
import { type Flow } from './Flow';
import { PHASE_ORDER, type Phase } from './Phase';
import { planSubstepGroups } from './Substeps';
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
    /** A vista da instância (spec 044), nos registros `perView`; ausente na da vista principal. */
    readonly view?: string;
    /**
     * O tamanho (pixels) do alvo em que a instância desenha: o do canvas, ou o do alvo da vista dela (spec 044, US6).
     * Quem dimensiona pelo alvo lê daqui, não do canvas.
     */
    targetSize(): { readonly width: number; readonly height: number } | undefined;
}

/** Construtor de um Flow, chamado pela C2 quando o Flow é necessário. */
export type FlowFactory<F extends Flow = Flow> = (ctx: FlowContext) => F;

/** Opções de registro: o nome, o rótulo de fase e a seleção do `bodyType` (a ordem do quadro vem das declarações). */
export interface RegisterOptions {
    /** Nome do estágio (único na fase). */
    readonly type: string;
    /** Rótulo de fase (medição e desempate entre estágios sem relação). */
    readonly phase: Phase;
    /**
     * Chave do pool atendido (`schema.name`, ou `schema.name:algoritmo` com `FlowDescriptor`). Com `bodyType`, a C2
     * instancia o Flow quando o pool passa a existir (primeiro corpo), uma instância por `bodyType`; sem `bodyType`,
     * o Flow é instanciado no registro.
     */
    readonly bodyType?: string;
    /** Maior vence na seleção do `bodyType` (não ordena o quadro). Default 0. */
    readonly priority?: number;
    /**
     * O estágio depende da vista (spec 044, US6): além da instância de sempre (a da vista principal), a C2 cria uma por
     * vista que entra na cena (`viewAdded`) e a descarta quando a vista sai. A instância de uma vista recebe os
     * descritores `scope: 'view'` dela pelo diretório.
     */
    readonly perView?: boolean;
    /** A vista da instância (preenchida pelo registro; ausente na da vista principal). */
    readonly view?: string;
}

/** Um estágio na ordem do quadro pelas dependências (spec 043): o que ele é e o que lê e escreve. */
export interface FrameNode {
    /** O `type` do Flow. */
    readonly type: string;
    /** O `bodyType` do registro, quando há. */
    readonly bodyType?: string;
    /** A vista da instância (spec 044), quando não é a principal. */
    readonly view?: string;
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

/** Como o grafo trata as declarações que não fecham. */
export interface FrameGraphOptions {
    /** Os dados que só a GPU escreve: a leitura de um deles sem escritor presente entra em `missing`. */
    readonly gpuOnly?: ReadonlySet<FrameDatum>;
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
}

/** O que o grafo recusa. */
export type FrameGraphErrorCode = 'cycle' | 'unordered-writers' | 'undeclared-access';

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
    const name = node.bodyType === undefined ? node.type : `${node.type}[${node.bodyType}]`;
    return node.view === undefined ? name : `${name}@${node.view}`;
}

/**
 * O desempate entre estágios sem relação (spec 043): o rótulo de fase e, dentro dele, a ordem em que os nós chegam — a de
 * registro (a ordenação é estável). Só decide entre estágios sem dado em comum, sem efeito no resultado; a sequência
 * escrita nos registros dá à GPU uma ordem melhor que a do nome (a luz rebatida média 1,3 ms mais barata, 2026-12-07).
 */
function compareNodes(a: FrameNode, b: FrameNode): number {
    return PHASE_ORDER.indexOf(a.phase) - PHASE_ORDER.indexOf(b.phase);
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
                // Duas somas seguem soma; soma e escrita viram escrita.
                const both = seen.access === 'accumulate' && access.access === 'accumulate';
                strongest.set(access.datum, {
                    ...seen,
                    access: both ? 'accumulate' : 'readWrite',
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
 * inteiro (ou um do dado inteiro e um de parte dele) sem sequência entre si são recusados, salvo dois que somam
 * (`accumulate`: comutam). A leitura com atraso ≥ 1
 * não cria dependência. A ordem entre estágios sem relação é fixa (o rótulo de fase, o `type`, o `bodyType`) e não
 * depende da ordem em que os estágios são dados.
 *
 * @param nodes Os estágios prontos.
 * @param options Os dados que só a GPU escreve e o modo de diagnóstico.
 * @throws FrameGraphError `unordered-writers` ou `cycle`, nomeando os estágios e os dados.
 */
export function buildFrameGraph(
    nodes: readonly FrameNode[],
    options: FrameGraphOptions = {},
): FrameGraph {
    const gpuOnly = options.gpuOnly ?? new Set<FrameDatum>();
    const sorted = [...nodes].sort(compareNodes);
    const edges: FrameEdge[] = [];
    const missing: FrameMissing[] = [];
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
                // O `after` nomeia o estágio pelo `type`: com as vistas (spec 044, US6), vale o da mesma vista de quem
                // declara, quando há; senão, todos os desse tipo (o estágio da cena, sem vista).
                const sameView = sorted.some(
                    (n) => n.type === type && n !== w.node && n.view === w.node.view,
                );
                for (const other of sorted) {
                    if (other.type !== type || other === w.node) continue;
                    if (sameView && other.view !== w.node.view) continue;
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
                // Duas somas atômicas comutam (C6): o resultado não depende de quem soma primeiro.
                if (a.access.access === 'accumulate' && b.access.access === 'accumulate') continue;
                // O mesmo estágio em duas vistas (spec 044, US6) escrevendo um dado da cena — os pedidos que as vistas
                // somam (as páginas da sombra, as texturas virtuais): sem sequência entre si; quem lê vem depois das
                // duas. A ordem entre as vistas sai dos outros dados (a vista lida por outra roda antes dela).
                if (
                    a.node.type === b.node.type
                    && a.node.bodyType === b.node.bodyType
                    && a.node.view !== b.node.view
                )
                    continue;
                if (reaches(a.node, b.node) || reaches(b.node, a.node)) continue;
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
    return { nodes, edges, order: orderOf(sorted, edges), missing };
}

/** A ordenação topológica (Kahn), tirando a cada passo o primeiro estágio livre pelo desempate (fase, registro). */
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

/** Um estágio no grafo exportado (spec 043, US8). */
export interface FrameGraphViewNode {
    /** O nome do estágio (`type`, com o `bodyType` entre colchetes quando há). */
    readonly name: string;
    readonly type: string;
    readonly bodyType?: string;
    /** A vista do estágio (spec 044, US7), quando não é a principal. */
    readonly view?: string;
    /** O rótulo de fase. */
    readonly phase: Phase;
    /** Parou no quadro (`ctx.idle()`). */
    readonly idle: boolean;
    /** O tempo de GPU no último quadro medido (`gpuFrameTimed.flowsMs`), com a medição por estágio ligada. */
    readonly ms?: number;
}

/** O grafo do quadro exportado para inspeção (spec 043, US8): o painel do app e os testes leem o objeto. */
export interface FrameGraphView {
    /** Sobe a cada vez que a ordem é refeita (`frameGraphChanged`). */
    readonly epoch: number;
    /** Os estágios na ordem em que são gravados. */
    readonly nodes: readonly FrameGraphViewNode[];
    /** As dependências: de quem escreve para quem lê (ou para o escritor seguinte), com o dado. */
    readonly edges: readonly {
        readonly from: string;
        readonly to: string;
        readonly datum: FrameDatum;
    }[];
    /** Os nomes na ordem (o mesmo que `nodes`, só os nomes). */
    readonly order: readonly string[];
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
    /** Os dados que o Flow pediu ao diretório e segue sem declarar: o estágio é recusado na ordem do quadro. */
    undeclaredOf?(flow: Flow): readonly FrameDatum[];
    /** O estágio parou neste quadro (`ctx.idle()`): não é gravado. */
    isIdle?(flow: Flow): boolean;
    /** A ordem do quadro foi refeita: a preparação dos estágios (`framePrepare`) passa a segui-la. */
    frameOrderChanged?(order: readonly Flow[]): void;
    /** O dado só é escrito na GPU (a CPU não o envia): lido sem escritor no quadro, falta. */
    isGpuOnly?(datum: FrameDatum): boolean;
    /** As vistas da cena além da principal (spec 044), pela chave. */
    views?(): readonly string[];
    /** O diretório no escopo da vista `view`: os descritores `scope: 'view'` são os da cópia dela. */
    directoryOf?(view: string): ResourceDirectory;
    /** O dado é de cada vista (um descritor `scope: 'view'`): no grafo, o de uma vista leva o nome dela. */
    isViewScoped?(datum: FrameDatum): boolean;
    /** O tamanho do alvo da vista `view`, ou `undefined` se ela não está na cena. */
    viewSize?(view: string): { readonly width: number; readonly height: number } | undefined;
}

/** Contexto e alocador da cena, ligados na criação da cena. */
export interface FlowRegistryHost {
    /** Contexto passado às factories (sem `bodyType`, a vista e o tamanho do alvo, que vêm do registro). */
    readonly context: Omit<FlowContext, 'bodyType' | 'view' | 'targetSize'>;
    /** Quem aloca as instâncias (`ResourceSystem`). */
    readonly allocator: FlowAllocator;
}

/** Um registro (factory + opções) e a instância corrente, quando existe. */
export interface FlowRegistration<F extends Flow = Flow> {
    /** Opções do registro, com `priority` resolvida (0 por padrão). */
    readonly options: Required<Omit<RegisterOptions, 'bodyType' | 'view'>> & {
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
    /** As instâncias das vistas além da principal (registros `perView`), pela chave da vista. */
    readonly viewFlows: Map<string, Flow>;
}

/**
 * Registro dos estágios da cena, por factory, e a ordem do quadro (spec 043): os estágios prontos ordenados pelo que
 * cada um lê e escreve — quem escreve um dado antes de quem o lê no mesmo quadro, os escritores do mesmo dado na
 * sequência que declaram (`after`). A fase é rótulo (medição e agrupamento) e só desempata estágios sem relação; a
 * prioridade só escolhe o Flow de um tipo de corpo: `override` → maior `priority` → último registrado.
 *
 * Declarações que não fecham recusam um estágio: ele não entra no quadro e o motor anuncia o erro (`engineError`,
 * estágio `frameGraph`). O que pediu ao diretório um dado sem declarar é recusado; num ciclo ou em dois escritores sem
 * sequência, o que ficou pronto por último entre os envolvidos.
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
    /** Os estágios do quadro, na ordem do grafo. */
    private ordered: readonly Flow[] = [];
    /** Os grupos de subpassos da ordem (`substepGroups`). */
    private substeps: ReadonlyMap<Flow, readonly Flow[]> = new Map();
    /** Em que ordem os estágios ficaram prontos (para recusar o último que fechou um erro). */
    private readonly readyAt = new Map<Flow, number>();
    private readySeq = 0;

    constructor(private readonly host?: FlowRegistryHost) {
        if (host !== undefined) {
            this.subscriptions.push(
                host.context.events.on('poolCreated', (e) => {
                    this.refreshBodyType(e.poolKey);
                }),
                host.context.events.on('viewAdded', (e) => {
                    for (const reg of this.registrations) this.refreshViews(reg, e.view);
                }),
                host.context.events.on('viewRemoved', (e) => {
                    for (const reg of this.registrations) this.releaseView(reg, e.view);
                }),
            );
            const stale = (): void => {
                this.frameDirty = true;
            };
            this.subscriptions.push(
                host.context.events.on('flowReady', (e) => {
                    this.readyAt.set(e.payload.flow, ++this.readySeq);
                    stale();
                }),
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

    /** Instâncias existentes com o rótulo de fase `phase`, na ordem de registro (não é a ordem do quadro). */
    flowsInPhase(phase: Phase): readonly Flow[] {
        const out: Flow[] = [];
        for (const reg of this.registrations) {
            if (reg.options.phase !== phase) continue;
            if (reg.flow !== undefined) out.push(reg.flow);
            out.push(...reg.viewFlows.values());
        }
        return out;
    }

    /** Os rótulos de fase, na ordem em que o desempate os usa. */
    phasesInOrder(): readonly Phase[] {
        return PHASE_ORDER;
    }

    /** Os estágios do quadro na ordem do grafo, que `refreshFrameOrder` refaz quando um deles entra, sai ou muda. */
    frameOrder(): readonly Flow[] {
        return this.ordered;
    }

    /**
     * O grafo do quadro para inspeção (spec 043, US8): os estágios na ordem (com o rótulo de fase, se pararam no quadro e,
     * com `flowsMs`, o tempo de GPU de cada um), as dependências com o dado e a época. Ausente antes da primeira ordem.
     */
    exportFrameGraph(flowsMs?: Readonly<Record<string, number>>): FrameGraphView | undefined {
        const graph = this.frame;
        if (graph === undefined) return undefined;
        const nodes = graph.order.map((n, i): FrameGraphViewNode => {
            const flow = this.ordered[i];
            const ms = flowsMs?.[n.type];
            return {
                name: frameNodeName(n),
                type: n.type,
                ...(n.bodyType !== undefined ? { bodyType: n.bodyType } : {}),
                ...(n.view !== undefined ? { view: n.view } : {}),
                phase: n.phase,
                idle: flow !== undefined && this.isIdle(flow),
                ...(ms !== undefined ? { ms } : {}),
            };
        });
        return {
            epoch: this.frameEpoch,
            nodes,
            edges: graph.edges.map((e) => ({
                from: frameNodeName(e.from),
                to: frameNodeName(e.to),
                datum: e.datum,
            })),
            order: nodes.map((n) => n.name),
        };
    }

    /**
     * Os grupos de subpassos da ordem do quadro (spec 045, T051b): por primeiro membro, os membros na ordem — o executor
     * grava o grupo inteiro, intercalado, na posição do primeiro. Refeitos com a ordem.
     */
    substepGroups(): ReadonlyMap<Flow, readonly Flow[]> {
        return this.substeps;
    }

    /** O estágio parou neste quadro (`ctx.idle()`, spec 043). */
    isIdle(flow: Flow): boolean {
        return this.host?.allocator.isIdle?.(flow) === true;
    }

    /** O rótulo de fase de um estágio instanciado. */
    phaseOf(flow: Flow): Phase | undefined {
        return this.phases.get(flow);
    }

    /** O rótulo de fase de cada estágio instanciado, guardado quando ele nasce (consultado a cada quadro). */
    private readonly phases = new Map<Flow, Phase>();

    /** Todos os estágios instanciados: os do quadro na ordem dele, depois os que ainda não estão prontos. */
    *allFlows(): IterableIterator<Flow> {
        yield* this.ordered;
        const inOrder = new Set(this.ordered);
        for (const reg of this.registrations) {
            if (reg.flow !== undefined && !inOrder.has(reg.flow)) yield reg.flow;
            for (const flow of reg.viewFlows.values()) if (!inOrder.has(flow)) yield flow;
        }
    }

    /**
     * O grafo do quadro (spec 043): os estágios prontos, as dependências entre eles e a ordem que sai delas. Ausente
     * antes do primeiro `refreshFrameOrder`.
     */
    frameGraph(): FrameGraph | undefined {
        return this.frame;
    }

    /**
     * Refaz a ordem do quadro, se algo mudou desde a última vez (um Flow pronto, suspenso ou fora, ou os acessos de um
     * deles). Um erro de declaração recusa o estágio que ficou pronto por último entre os envolvidos e a ordem é refeita
     * sem ele; cada recusa vira `engineError`. Anuncia a ordem nova (`frameGraphChanged`) e cada leitura deste quadro
     * de um dado que só a GPU escreve e que nenhum estágio pronto escreve (`frameDatumMissing`). Chamado antes da
     * gravação do quadro; sem mudança, não faz nada.
     */
    refreshFrameOrder(): void {
        const host = this.host;
        if (!this.frameDirty || host === undefined) return;
        this.frameDirty = false;
        const flows = this.readyNodes(host.allocator);
        const gpuOnly = new Set<FrameDatum>();
        for (const node of flows.keys()) {
            for (const a of node.accesses) {
                if (host.allocator.isGpuOnly?.(a.datum) === true) gpuOnly.add(a.datum);
            }
        }
        const rejected: FrameGraphRejection[] = [];
        const reject = (node: FrameNode, e: FrameGraphError): void => {
            flows.delete(node);
            rejected.push({ flow: frameNodeName(node), code: e.code, message: e.message });
            const message = `${e.message} '${frameNodeName(node)}' fica fora do quadro.`;
            // Erro de programação: também no console, para não passar em silêncio onde ninguém escuta o evento.
            console.error(message);
            host.context.events.emit('engineError', {
                stage: 'frameGraph',
                filter: 'validation',
                message,
            });
        };
        for (const [node, flow] of [...flows]) {
            const undeclared = host.allocator.undeclaredOf?.(flow) ?? [];
            if (undeclared.length === 0) continue;
            const name = frameNodeName(node);
            reject(
                node,
                new FrameGraphError(
                    'undeclared-access',
                    [name],
                    undeclared,
                    `Grafo do quadro: '${name}' pediu ao diretório sem declarar: `
                        + `${undeclared.map((d) => `'${d}'`).join(', ')} — declare o slot, a direção ou 'uses'.`,
                ),
            );
        }
        let graph: FrameGraph | undefined;
        while (graph === undefined) {
            try {
                graph = buildFrameGraph([...flows.keys()], { gpuOnly });
            } catch (e) {
                if (!(e instanceof FrameGraphError)) throw e;
                reject(this.lastReady(flows, e.flows), e);
            }
        }
        this.frame = graph;
        this.ordered = graph.order.map((n) => flows.get(n)!);
        // Os grupos de subpassos (spec 045, T051b): intercalados só onde a ordem deixa.
        const edges = new Set(
            graph.edges.map((e) => `${frameNodeName(e.from)}→${frameNodeName(e.to)}`),
        );
        const names = new Map(graph.order.map((n) => [flows.get(n)!, frameNodeName(n)] as const));
        this.substeps = planSubstepGroups(this.ordered, (a, b) =>
            edges.has(`${names.get(a)}→${names.get(b)}`),
        );
        host.allocator.frameOrderChanged?.(this.ordered);
        const epoch = ++this.frameEpoch;
        host.context.events.emit('frameGraphChanged', {
            epoch,
            order: graph.order.map(frameNodeName),
            rejected,
        });
        for (const m of graph.missing) {
            host.context.events.emit('frameDatumMissing', {
                reader: frameNodeName(m.reader),
                datum: m.datum,
            });
        }
    }

    /** Entre os estágios nomeados num erro, o que ficou pronto por último (é quem fechou o erro). */
    private lastReady(flows: ReadonlyMap<FrameNode, Flow>, names: readonly string[]): FrameNode {
        let best: FrameNode | undefined;
        let bestAt = -1;
        for (const [node, flow] of flows) {
            if (!names.includes(frameNodeName(node))) continue;
            const at = this.readyAt.get(flow) ?? 0;
            if (at >= bestAt) {
                best = node;
                bestAt = at;
            }
        }
        // Os nomes vêm dos nós do grafo: algum deles está entre os prontos.
        return best!;
    }

    /** Os Flows prontos, cada um como um nó com o que lê e escreve. */
    private readyNodes(allocator: FlowAllocator): Map<FrameNode, Flow> {
        const flows = new Map<FrameNode, Flow>();
        const add = (reg: MutableRegistration, flow: Flow | undefined, view?: string): void => {
            if (flow?.lifecycle !== 'ready') return;
            const bodyType = reg.options.bodyType;
            let accesses = allocator.flowAccesses?.(flow) ?? [];
            // O dado de cada vista leva o nome dela: as instâncias de duas vistas não escrevem o mesmo dado.
            if (view !== undefined && allocator.isViewScoped !== undefined)
                accesses = accesses.map((a) =>
                    allocator.isViewScoped!(a.datum) ? { ...a, datum: `${a.datum}@${view}` } : a,
                );
            // A vista que lê o que ela mesma apresenta (o material com a imagem da vista, visto por ela): o valor é o
            // do quadro anterior — o estágio que desenha vem antes do que apresenta.
            if (view !== undefined) {
                const own = `desc:canvas.color@${view}`;
                accesses = accesses.map((a) =>
                    a.datum === own && a.access === 'read' && a.lag === 0 && a.after.length === 0
                        ? { ...a, previous: true }
                        : a,
                );
            }
            flows.set(
                {
                    type: flow.type,
                    ...(bodyType !== undefined ? { bodyType } : {}),
                    ...(view !== undefined ? { view } : {}),
                    phase: reg.options.phase,
                    accesses,
                },
                flow,
            );
        };
        for (const reg of this.registrations) {
            add(reg, reg.flow);
            for (const [view, flow] of reg.viewFlows) add(reg, flow, view);
        }
        return flows;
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
                perView: options.perView === true,
                ...(options.bodyType !== undefined ? { bodyType: options.bodyType } : {}),
            },
            factory,
            flow: undefined,
            override,
            order: this.order++,
            viewFlows: new Map(),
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
        reg.flow = this.create(reg, undefined);
        // As vistas que já estão na cena ganham a instância delas junto.
        for (const view of this.host?.allocator.views?.() ?? []) this.refreshViews(reg, view);
    }

    /** A instância do registro para a vista `view` (a principal: `undefined`), criada e alocada. */
    private create(reg: MutableRegistration, view: string | undefined): Flow {
        const host = this.host;
        if (host === undefined) {
            throw new FlowRegistrationError(
                `FlowRegistry: '${reg.options.type}' registrado sem cena (crie o registro por createScene).`,
            );
        }
        // O diretório que o estágio recebe avisa a C2 de cada dado que ele pede (spec 043). Os pedidos feitos dentro do
        // construtor, antes de o Flow existir, não têm a quem atribuir e passam. O de uma vista é o do escopo dela.
        const watched: { flow: Flow | undefined } = { flow: undefined };
        const directory =
            view === undefined
                ? host.context.resources
                : (host.allocator.directoryOf?.(view) ?? host.context.resources);
        const flow = reg.factory({
            ...host.context,
            resources: watchDirectory(directory, (access) => {
                if (watched.flow !== undefined) host.allocator.flowAccessed?.(watched.flow, access);
            }),
            ...(reg.options.bodyType !== undefined ? { bodyType: reg.options.bodyType } : {}),
            ...(view !== undefined ? { view } : {}),
            targetSize: () =>
                view === undefined
                    ? host.context.core.canvasSize()
                    : host.allocator.viewSize?.(view),
        });
        watched.flow = flow;
        this.phases.set(flow, reg.options.phase);
        host.allocator.ensureFlowAllocated(
            flow,
            view === undefined ? reg.options : { ...reg.options, view },
        );
        return flow;
    }

    /** O registro `perView` instanciado ganha a instância da vista `view`, se ainda não a tem. */
    private refreshViews(reg: MutableRegistration, view: string): void {
        if (!reg.options.perView || reg.flow === undefined || reg.viewFlows.has(view)) return;
        reg.viewFlows.set(view, this.create(reg, view));
        this.frameDirty = true;
    }

    /** Descarta a instância do registro para a vista `view`. */
    private releaseView(reg: MutableRegistration, view: string): void {
        const flow = reg.viewFlows.get(view);
        if (flow === undefined) return;
        reg.viewFlows.delete(view);
        this.discard(flow);
    }

    private release(reg: MutableRegistration): void {
        for (const view of [...reg.viewFlows.keys()]) this.releaseView(reg, view);
        if (reg.flow === undefined) return;
        const flow = reg.flow;
        reg.flow = undefined;
        this.discard(flow);
    }

    private discard(flow: Flow): void {
        this.phases.delete(flow);
        this.readyAt.delete(flow);
        this.frameDirty = true;
        this.host?.allocator.releaseFlow(flow);
    }
}
