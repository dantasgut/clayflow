import type { FrameAccess, FrameDatum } from './frameAccess';
import { PHASE_ORDER, type Phase } from './Phase';

/** Um estágio no grafo do quadro (spec 043): o que ele é e o que lê e escreve. */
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
     * o diagnóstico de uma cena inteira. O ciclo é recusado sempre.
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
            for (const w of writers) link(w.node, r.node, datum);
        }
    }
    return { nodes, edges, order: orderOf(sorted, edges), missing, conflicts };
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
